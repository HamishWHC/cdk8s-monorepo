import { assert } from "@hamishwhc/cdk8s-monorepo-utils/assert";
import { logger } from "@hamishwhc/cdk8s-monorepo-utils/logger";
import { cdk8sOpinionatedCli } from "cdk8s-opinionated-cli";
import { option, optional } from "cmd-ts";
import { execa } from "execa";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { synth } from ".";
import { Config, exportConfigJsonSchema, type RawConfig } from "./schema/config";
import { ConfigArg, findFirstConfig } from "./utils/config-arg";
import { joinHostname } from "./utils/hostnames";
import { APP_ROOT } from "./utils/paths";

/**
 * One local cluster per git worktree, so worktrees don't fight over it: `homelab-dev` for the main checkout,
 * `homelab-<worktree directory>` otherwise. scripts/local-cluster-name.sh decides, so the justfile agrees.
 */
const LOCAL_CLUSTER_NAME = (
	await execa(path.join(APP_ROOT, "scripts/local-cluster-name.sh"), [APP_ROOT])
).stdout.trim();

/**
 * What separates the local clusters of different worktrees, so several can run at once. The main checkout gets host
 * ports 7080 and 7443 for 80 and 443 (not 8080/8443, which other local clusters tend to hold) and talosctl's default
 * subnet; a worktree gets a port pair and a subnet derived from its cluster's name.
 */
function localNetwork(name: string): { http: number; https: number; subnet: string } {
	if (name === "homelab-dev") return { http: 7080, https: 7443, subnet: "10.5.0.0/24" };
	const hash = createHash("sha256").update(name).digest();
	const http = 20000 + (hash.readUInt16BE(0) % 5000) * 2;
	return { http, https: http + 1, subnet: `10.6.${hash[2]}.0/24` };
}

/** The parts of talos/cluster.yaml the local cluster uses. */
interface TalosClusterFile {
	talos: { version: string };
	kubernetes: { version: string };
}

await cdk8sOpinionatedCli({
	command: {
		name: "pnpm cli",
		description: "CLI for generating and locally testing the Homelab cluster.",
	},
	args: {
		env: option({
			type: optional(ConfigArg),
			long: "env",
			short: "e",
			description:
				"environment config to use during generation, config will be loaded from `config.<env>.<yaml|yml|json>`",
		}),
	},
	hooks: {
		async startup(ctx) {
			await exportConfigJsonSchema();
			return { env: ctx.args.env ?? (await findFirstConfig()) };
		},
	},
	async synth({ data: { env }, command }) {
		return await synth({
			config: env.config,
			environment: {
				name: env.name,
				isLocal: command === "local",
			},
		});
	},
	subcommands: {
		local: {
			enabled: true,
			clusterName: LOCAL_CLUSTER_NAME,
			// Talos in Docker, with the real cluster's Talos and Kubernetes versions and its patches where they apply
			// (talos/patches/local.yaml stands in for the disk layout). See docs/talos.md#the-local-cluster.
			async talos() {
				const talosDir = path.join(APP_ROOT, "talos");
				const cluster: TalosClusterFile = parse(await readFile(path.join(talosDir, "cluster.yaml"), "utf8"));
				const patch = (name: string) => path.join(talosDir, "patches", `${name}.yaml`);
				const network = localNetwork(LOCAL_CLUSTER_NAME);
				logger.info(
					`Local cluster ${LOCAL_CLUSTER_NAME}: HTTP on port ${network.http}, HTTPS on ${network.https}`,
				);
				return {
					image: `ghcr.io/siderolabs/talos:${cluster.talos.version}`,
					kubernetesVersion: cluster.kubernetes.version,
					// One schedulable control plane node, like the real ones (Talos's Docker provisioner only makes one).
					// No workers: LoadBalancer Services get the addresses of nodes running their pods, and only the
					// control plane node's ports are published.
					workers: 0,
					cpusControlPlanes: "4.0",
					memoryControlPlanes: "8GiB",
					configPatches: [patch("local")],
					configPatchesControlPlanes: [patch("controlplane")],
					// Envoy Gateway's LoadBalancer Services get node addresses (Cilium node IPAM), so the control plane
					// node's 80 and 443 reach them.
					ports: [
						{ hostPort: network.http, containerPort: 80 },
						{ hostPort: network.https, containerPort: 443 },
					],
					subnet: network.subnet,
				};
			},
			hooks: {
				async preSynth({ data: { env }, registry }) {
					assert(registry !== null, "Registry information is required for local dev");

					const base = env.config;
					const config = Config.safeParse({
						...base,
						domains: {
							main: {
								...base.domains.main,
								domain: joinHostname(base.domains.main.domain, "k3d.hamishwhc.com"),
							},
						},
						dns: { enable: false },
						publicAccess: { enable: false },
						acme: { enable: false },
						// Local clusters read their own vault, read-only, and keep generated secrets to themselves, so any
						// number of them can run (see docs/secrets.md).
						secrets: { onePassword: { vault: "Homelab Dev", push: false } },
						// Local clusters don't back up.
						backups: undefined,
						// Docker's network isn't the LAN: LoadBalancer Services get node addresses, which the published ports reach.
						network: {},
						images: {
							...base.images,
							destination: `${registry.name}:${registry.port}`,
						},
					} satisfies RawConfig);
					if (!config.success) {
						logger.fatal("Failed to parse local configuration:", {
							error: config.error,
						});
						throw new Error("Invalid local configuration");
					}

					env.name = "local";
					env.config = config.data;

					return { env };
				},
				// The 1Password token External Secrets reads Homelab Dev with: never in the manifests.
				async preDeploy({ kubeconfig, kubeContext }) {
					assert(kubeconfig !== null, "Talos local clusters have their own kubeconfig");
					await execa(
						path.join(APP_ROOT, "scripts/bootstrap-secrets.sh"),
						["local", "--kubeconfig", kubeconfig, "--context", kubeContext],
						{ stdout: "inherit", stderr: "inherit" },
					);
				},
			},
		},
	},
});
