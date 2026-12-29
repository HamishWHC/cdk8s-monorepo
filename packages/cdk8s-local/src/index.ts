import type { ArgTypes, Output } from "@hamishwhc/cdk8s-monorepo-utils/cmd-ts-types";
import { logger } from "@hamishwhc/cdk8s-monorepo-utils/logger";
import { resolveThunk } from "@hamishwhc/cdk8s-monorepo-utils/thunk";
import { KbldConfig } from "cdk8s-kbld2";
import { binary, command, run, type Runner } from "cmd-ts";
import type { ArgParser } from "cmd-ts/dist/cjs/argparser.js";
import type { Aliased, Descriptive, Named, PrintHelp, ProvidesHelp, Versioned } from "cmd-ts/dist/cjs/helpdoc.js";
import { ConstructOrder } from "constructs";
import { $, ExecaError } from "execa";
import isWsl from "is-wsl";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Config } from "./config";
import { defaultArgs, type DefaultArgs } from "./default-args";
import { getK3dNodes } from "./get-k3d-nodes";
import { getRegistry, type RegistryInfo } from "./get-registry";
import { resolveK3dConfig, type K3dConfigResolution } from "./k3d-config";
import {
	checkRequirements,
	CommonRequirements,
	DEFAULT_REQUIREMENTS,
	K3D_REQUIREMENTS,
	TALOS_REQUIREMENTS,
} from "./requirements";
import {
	createTalosCluster,
	deleteTalosCluster,
	getTalosRegistry,
	planTalosRegistry,
	talosCluster,
	talosClusterExists,
	type TalosConfig,
} from "./talos";

type ManifestSource = { type: "directory"; path: string } | { type: "buffer"; buffer: Uint8Array };

// Output goes to the terminal, as with a shell.
const $$ = $({ stdout: "inherit", stderr: "inherit" });

export type {
	BindMountVolume,
	EnvironmentVariable,
	K3dConfig,
	K3dConfigResolution,
	K3dSimpleConfig,
	K3DSimpleConfigV1Alpha5,
	K3sArg,
	Port,
} from "./k3d-config";
export type { RegistryInfo } from "./get-registry";
export type { TalosCluster, TalosConfig, TalosPort } from "./talos";
export { isPortFree } from "./free-port";
export { getK3dNodes, type K3dNode } from "./get-k3d-nodes";
export type { Config, DefaultArgs };
export { CommonRequirements, isWsl };

export type Command<Arguments extends ArgTypes> = ArgParser<Output<DefaultArgs & Arguments>> &
	PrintHelp &
	ProvidesHelp &
	Named &
	Runner<Output<DefaultArgs & Arguments>, Promise<number | undefined>> &
	Partial<Versioned & Descriptive & Aliased>;

/**
 * Creates a cdk8s-local CLI command based on the provided configuration.
 *
 * Unless you want to integrate a cdk8s-local command into an existing cmd-ts CLI, you probably want to use `cdk8sLocal` instead.
 */
export function cdk8sLocalCommand<Arguments extends ArgTypes, Data>(
	config: Config<Arguments, Data>,
): Command<Arguments> {
	return command({
		name: config.command?.name ?? "local",
		description:
			config.command?.description ?? "Synthesises, builds and deploys your CDK8s app to a local k3d cluster.",
		args: {
			// oxlint-disable-next-line typescript/no-non-null-assertion -- spreading `undefined` adds nothing, and `!` keeps cmd-ts's argument types inferred
			...config.args!,
			...defaultArgs,
		},
		handler: async (args) => {
			const startupCtx = { args, command: "local" as const };
			// The types forbid both; this catches untyped callers.
			if (config.k3d !== undefined && config.talos !== undefined) {
				throw new Error("cdk8s-local: set `k3d` or `talos`, not both.");
			}
			const provider = config.talos === undefined ? ("k3d" as const) : ("talos" as const);
			const additionalRequirements = (await resolveThunk(config.requirements, startupCtx)) ?? [];
			await checkRequirements([
				...(provider === "talos" ? TALOS_REQUIREMENTS : K3D_REQUIREMENTS),
				...DEFAULT_REQUIREMENTS,
				...additionalRequirements,
			]);

			const ctx = {
				...startupCtx,
				// oxlint-disable-next-line typescript/consistent-type-assertions -- without a startup hook there's no `Data`; `{}` stands in for it
				data: (await config.hooks?.startup?.(startupCtx)) ?? ({} as Data),
			};

			const clusterName = (await resolveThunk(config.clusterName, ctx)) ?? "cdk8s-local";

			const talosConfig: TalosConfig | undefined =
				provider === "talos" ? await resolveThunk(config.talos, ctx) : undefined;

			let exists: boolean;
			if (provider === "talos") {
				exists = await talosClusterExists(clusterName);
			} else {
				exists = (await $({ reject: false })`k3d cluster get ${clusterName}`).exitCode === 0;
			}
			if (exists && args.recreate) {
				logger.info(`Deleting existing ${provider} cluster...`);
				if (provider === "talos") {
					await deleteTalosCluster(clusterName, talosConfig);
				} else {
					await $`k3d cluster delete ${clusterName}`;
				}
			}
			const create = !exists || args.recreate;

			let registry: RegistryInfo | null = null;
			let k3dConfigResolution: K3dConfigResolution | null = null;
			if (provider === "talos") {
				registry = create
					? await planTalosRegistry(clusterName, talosConfig)
					: await getTalosRegistry(clusterName);
			} else if (create) {
				const k3dConfig = await resolveThunk(config.k3d, ctx);
				k3dConfigResolution = await resolveK3dConfig(clusterName, k3dConfig);
				registry = k3dConfigResolution.registry;
			} else {
				registry = await getRegistry(clusterName);
			}

			const talos = provider === "talos" ? talosCluster(clusterName, talosConfig) : null;
			const kubeContext = talos?.kubeContext ?? `k3d-${clusterName}`;
			const kubeconfig = talos?.kubeconfig ?? null;
			const synthCtx = {
				...ctx,
				provider,
				create,
				registry,
				clusterName,
				kubeContext,
				kubeconfig,
			};
			synthCtx.data = (await config.hooks?.preSynth?.(synthCtx)) ?? synthCtx.data;

			logger.info("Running synth (generating manifests)...");
			const app = await config.synth(synthCtx);
			await rm(app.outdir, { recursive: true, force: true });
			app.synth();

			if (args.synth) {
				logger.info(
					"Synth complete, skipping build and deploy, find manifests in " +
						path.relative(process.cwd(), app.outdir),
				);
				return undefined;
			}

			if (provider === "talos" && create) {
				logger.info(`Creating Talos cluster (${clusterName})...`);
				await createTalosCluster(clusterName, talosConfig, registry);
			}

			if (k3dConfigResolution) {
				logger.info(`Creating k3d cluster (${clusterName})...`);
				if (k3dConfigResolution.originalConfig?.configureCilium && isWsl) {
					logger.warn("Cilium configuration is not supported on WSL, skipping Cilium setup for k3d.");
					k3dConfigResolution.originalConfig.configureCilium = false;
				}

				await Promise.all(
					(k3dConfigResolution.originalConfig?.volumes ?? []).map(async (volume) => {
						if (volume.deleteOnClusterCreate) {
							await rm(volume.hostPath, { recursive: true, force: true });
						}
						await mkdir(volume.hostPath, { recursive: true });
					}),
				);

				await $$({ input: k3dConfigResolution.resolvedConfig, stdin: "pipe" })`k3d cluster create -c -`;

				if (k3dConfigResolution.originalConfig?.configureCilium) {
					const nodes = await getK3dNodes(clusterName);
					// Magic to make Cilium work on MacOS (and hopefully Linux) Docker Desktop/OrbStack:
					// - https://sandstorm.de/blog/posts/running-cilium-in-k3s-and-k3d-lightweight-kubernetes-on-mac-os-for-development
					// - https://github.com/cilium/cilium/issues/10516
					// - https://github.com/k3d-io/k3d/issues/363
					// - https://docs.cilium.io/en/v1.14/installation/rancher-desktop/#rancher-desktop-install
					// - https://github.com/istio/istio/issues/54865
					const script = [
						"mount bpffs /sys/fs/bpf -t bpf",
						"mount --make-shared /sys/fs/bpf",
						"mkdir -p /run/cilium/cgroupv2",
						"mount -t cgroup2 none /run/cilium/cgroupv2",
						"mount --make-shared /run/cilium/cgroupv2",
						"mount --make-rshared /var/run",
					].join(" && ");
					await Promise.all(
						nodes
							.filter(({ role }) => role === "server" || role === "agent")
							.map(({ name }) => $$`docker exec ${name} sh -c ${script}`),
					);
				}
			}

			let manifestSource: ManifestSource = { type: "directory" as const, path: app.outdir };
			if (app.node.findAll(ConstructOrder.POSTORDER).find((c) => c instanceof KbldConfig)) {
				logger.info("Detected kbld config construct, running kbld...");
				try {
					const { stdout } = await $({ encoding: "buffer", stderr: "inherit" })`kbld -f ${app.outdir}`;
					manifestSource = { type: "buffer" as const, buffer: stdout };
				} catch (e) {
					if (e instanceof ExecaError) {
						logger.fatal("Failed to build images from manifests.");
						return 1;
					}
					throw e;
				}
			} else if (args.build) {
				logger.warn(
					"The --build flag was set but no kbld config was found in the app. Skipping build step - no manifests will be emitted on stdout.",
				);
			}

			if (args.build) {
				if (manifestSource.type === "buffer") {
					process.stdout.write(manifestSource.buffer);
				}
				return undefined;
			}

			logger.info("Applying manifests to local cluster...");

			// The cluster's context is never switched to (see `resolveK3dConfig` and `createTalosCluster`), so target it
			// explicitly.
			const kubeconfigArgs = kubeconfig ? ["--kubeconfig", kubeconfig] : [];
			const contextCheck = await $({
				reject: false,
			})`kubectl ${kubeconfigArgs} config get-contexts ${kubeContext}`;
			if (contextCheck.exitCode !== 0) {
				logger.fatal(
					provider === "talos"
						? `kubectl context ${kubeContext} is missing from ${kubeconfig}. Recreate the cluster with --recreate.`
						: `kubectl context ${kubeContext} does not exist. Run \`k3d kubeconfig merge ${clusterName}\` or recreate the cluster.`,
				);
				return 1;
			}

			await config.hooks?.preDeploy?.(synthCtx);

			// TODO: Re-evaluate if this is needed in general - it was originally added as I used to only include CRDs when creating a cluster.
			// const filterJson = {
			// 	not: { and: [{ ops: ["delete"] }, { existingResource: { kinds: ["CustomResourceDefinition"] } }] },
			// };
			// const filter = `--diff-filter=${JSON.stringify(filterJson)}`;
			try {
				const commonArguments = [
					"-y",
					"-a",
					clusterName,
					...(kubeconfig ? ["--kubeconfig", kubeconfig] : []),
					"--kubeconfig-context",
					kubeContext,
				];
				if (manifestSource.type === "directory") {
					await $$`kapp deploy ${commonArguments} -f ${manifestSource.path}`;
				} else {
					await $$({ input: manifestSource.buffer, stdin: "pipe" })`kapp deploy ${commonArguments} -f -`;
				}
			} catch (e) {
				if (e instanceof ExecaError) {
					logger.fatal("Failed to deploy manifests to local cluster.");
					return 1;
				}
				throw e;
			}

			logger.info("Local deployment successful.");
			return undefined;
		},
	});
}

export async function cdk8sLocal<Arguments extends ArgTypes, Data>(config: Config<Arguments, Data>) {
	const cmd = cdk8sLocalCommand(config);
	await run(binary(cmd), process.argv);
}
