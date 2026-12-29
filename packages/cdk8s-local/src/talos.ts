import type { Awaitable } from "@hamishwhc/cdk8s-monorepo-utils/awaitable";
import { logger } from "@hamishwhc/cdk8s-monorepo-utils/logger";
import { $ } from "execa";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { isPortFree } from "./free-port";
import { registryInfo, type RegistryInfo } from "./get-registry";

// Output goes to the terminal, as with a shell.
const $$ = $({ stdout: "inherit", stderr: "inherit" });

/** The image the local registry container runs. */
const REGISTRY_IMAGE = "registry:3";
/** Marks the registry container as this cluster's, so it can be found and removed with the cluster. */
const REGISTRY_LABEL = "cdk8s-local.talos.cluster";

export interface TalosPort {
	hostPort: number;
	containerPort: number;
	/** @default "tcp" */
	protocol?: "tcp" | "udp";
}

export interface TalosConfig {
	/**
	 * The Talos image the nodes run, e.g. `ghcr.io/siderolabs/talos:v1.15.0`. Pin it to the version your real cluster
	 * runs, so the local cluster mirrors it.
	 *
	 * @default talosctl's own version
	 */
	image?: string;
	/**
	 * The Kubernetes version, e.g. `1.37.4`.
	 *
	 * @default talosctl's default
	 */
	kubernetesVersion?: string;
	/**
	 * Number of worker nodes. Talos's Docker provisioner always creates exactly one control plane node.
	 * @default 1
	 */
	workers?: number;
	/** CPU share of each control plane node, e.g. `"2.0"`. */
	cpusControlPlanes?: string;
	/** CPU share of each worker node, e.g. `"2.0"`. */
	cpusWorkers?: string;
	/** Memory limit of each control plane node, e.g. `"4GiB"`. */
	memoryControlPlanes?: string;
	/** Memory limit of each worker node, e.g. `"4GiB"`. */
	memoryWorkers?: string;

	/**
	 * Machine config patches applied to every node, as file paths or YAML strings (multi-document patches are fine).
	 * Use the same patches as your real cluster wherever they apply to Docker, so the two stay alike.
	 */
	configPatches?: string[];
	/** Machine config patches applied to the control plane node only. */
	configPatchesControlPlanes?: string[];
	/** Machine config patches applied to worker nodes only. */
	configPatchesWorkers?: string[];

	/**
	 * Ports published on the host, forwarded to the control plane node (Talos's Docker provisioner only exposes ports
	 * on that node).
	 */
	ports?: TalosPort[];

	/**
	 * The cluster's Docker network. Clusters that run at once need different subnets: talosctl gives them all its
	 * default otherwise, and the second fails to start.
	 *
	 * @default "10.5.0.0/24" (talosctl's)
	 */
	subnet?: string;

	/**
	 * Where talosctl keeps the cluster's state. The cluster's `talosconfig` and `kubeconfig` are written to
	 * `<stateDir>/<clusterName>/`, never to your default ones.
	 *
	 * @default "~/.talos/clusters"
	 */
	stateDir?: string;

	/**
	 * Whether to run a local registry for images built by kbld. The nodes are configured with a mirror from the push
	 * address (`localhost:<port>`) to it, so manifests can refer to images by the address they were pushed to.
	 *
	 * Set to `null` to run no registry.
	 *
	 * @default "<clusterName>-registry"
	 */
	registryName?: string | null;

	/**
	 * Arguments added to `talosctl cluster create docker` as-is, for options not covered above.
	 */
	extraArgs?: string[] | ((registry: RegistryInfo | null) => Awaitable<string[]>);
}

export interface TalosCluster {
	clusterName: string;
	/** The kubeconfig file holding the cluster's context. */
	kubeconfig: string;
	/** The cluster's kubectl context (`admin@<clusterName>`). */
	kubeContext: string;
	/** The cluster's talosconfig file. */
	talosconfig: string;
}

export function talosStateDir(config: TalosConfig | undefined) {
	return config?.stateDir ?? path.join(os.homedir(), ".talos", "clusters");
}

export function talosCluster(clusterName: string, config: TalosConfig | undefined): TalosCluster {
	const dir = path.join(talosStateDir(config), clusterName);
	return {
		clusterName,
		kubeconfig: path.join(dir, "kubeconfig"),
		kubeContext: `admin@${clusterName}`,
		talosconfig: path.join(dir, "talosconfig"),
	};
}

async function containerIds(filter: string): Promise<string[]> {
	const { stdout } = await $`docker ps -a --filter ${filter} --format ${"{{.ID}}"}`;
	return stdout.split("\n").filter(Boolean);
}

export async function talosClusterExists(clusterName: string): Promise<boolean> {
	return (await containerIds(`label=talos.cluster.name=${clusterName}`)).length > 0;
}

/**
 * Deletes the cluster, its registry and its state. Also cleans up after a creation that failed part-way, which
 * `talosctl cluster destroy` alone can't (it needs the state file, written last).
 */
export async function deleteTalosCluster(clusterName: string, config: TalosConfig | undefined) {
	// The registry first: talosctl can't remove the cluster's network while it's still connected.
	const registries = await containerIds(`label=${REGISTRY_LABEL}=${clusterName}`);
	if (registries.length > 0) {
		await $`docker rm -f ${registries}`;
	}
	await $({
		reject: false,
		stdout: "inherit",
		stderr: "inherit",
	})`talosctl cluster destroy --force --name ${clusterName} --state ${talosStateDir(config)}`;
	const nodes = await containerIds(`label=talos.cluster.name=${clusterName}`);
	if (nodes.length > 0) {
		await $`docker rm -f ${nodes}`;
	}
	await $({ reject: false })`docker network rm ${clusterName}`;
	await rm(path.join(talosStateDir(config), clusterName), { recursive: true, force: true });
}

interface PortBinding {
	HostIp: string;
	HostPort: string;
}

async function publishedPort(container: string, port: string): Promise<number | null> {
	const { stdout } = await $({
		reject: false,
	})`docker inspect --format ${"{{json .NetworkSettings.Ports}}"} ${container}`;
	if (!stdout) {
		return null;
	}
	const ports: Record<string, PortBinding[] | null> = JSON.parse(stdout);
	const [binding] = ports[port] ?? [];
	return binding ? parseInt(binding.HostPort) : null;
}

/** Finds the registry of an existing cluster, if it has one. */
export async function getTalosRegistry(clusterName: string): Promise<RegistryInfo | null> {
	const [id] = await containerIds(`label=${REGISTRY_LABEL}=${clusterName}`);
	if (!id) {
		return null;
	}
	const { stdout: name } = await $`docker inspect --format ${"{{.Name}}"} ${id}`;
	const port = await publishedPort(id, "5000/tcp");
	return port ? registryInfo(name.replace(/^\//, ""), port) : null;
}

const randomPort = () => 10000 + Math.floor(Math.random() * 50000);

async function randomFreePort() {
	const candidates = Array.from({ length: 20 }, randomPort);
	const free = await Promise.all(candidates.map((port) => isPortFree(port)));
	return candidates.find((_, i) => free[i]) ?? randomPort();
}

/** A flag and its value, or nothing when there's no value. */
const optional = (flag: string, value: string | number | undefined) => (value === undefined ? [] : [flag, `${value}`]);

/** Each patch is a file path, or YAML; talosctl takes YAML inline and `@<path>` for files. */
const patchArg = (patch: string) => (patch.includes("\n") || patch.trimStart().startsWith("{") ? patch : `@${patch}`);

/**
 * Picks the registry's name and port, for the synth step, before anything is created.
 */
export async function planTalosRegistry(clusterName: string, config: TalosConfig | undefined) {
	if (config?.registryName === null) {
		return null;
	}
	return registryInfo(config?.registryName ?? `${clusterName}-registry`, await randomFreePort());
}

/**
 * Creates the cluster with talosctl's Docker provisioner, and its registry.
 *
 * The cluster's talosconfig and kubeconfig go to their own files (see `TalosCluster`), so creating a cluster never
 * changes your default contexts.
 */
export async function createTalosCluster(
	clusterName: string,
	config: TalosConfig | undefined,
	registry: RegistryInfo | null,
): Promise<TalosCluster> {
	const cluster = talosCluster(clusterName, config);
	const stateDir = talosStateDir(config);

	const hostPorts = (config?.ports ?? []).map(({ hostPort }) => hostPort);
	const free = await Promise.all(hostPorts.map((port) => isPortFree(port)));
	const taken = hostPorts.filter((_, i) => !free[i]);
	if (taken.length > 0) {
		throw new Error(`Host port(s) ${taken.join(", ")} are in use; free them or change \`talos.ports\`.`);
	}

	// talosctl creates the cluster's own directory (where the talosconfig and kubeconfig go) and refuses an existing
	// one. This only runs when no such cluster exists, so any directory left is stale (e.g. from an interrupted run).
	await rm(path.join(stateDir, clusterName), { recursive: true, force: true });
	await mkdir(stateDir, { recursive: true });

	if (registry) {
		await $`docker run -d --restart unless-stopped --name ${registry.name} --label ${`${REGISTRY_LABEL}=${clusterName}`} -p ${`127.0.0.1:${registry.port}:5000`} ${REGISTRY_IMAGE}`;
	}

	const patches = [
		...(registry
			? [
					// Images are pushed to, and referred to by, `localhost:<port>`, which inside a node is the node itself.
					stringify({
						apiVersion: "v1alpha1",
						kind: "RegistryMirrorConfig",
						name: registry.pushAddress,
						endpoints: [{ url: `http://${registry.name}:5000` }],
						skipFallback: true,
					}),
				]
			: []),
		...(config?.configPatches ?? []),
	];

	const extraArgs =
		typeof config?.extraArgs === "function" ? await config.extraArgs(registry) : (config?.extraArgs ?? []);

	const ports = (config?.ports ?? [])
		.map(({ hostPort, containerPort, protocol }) => `${hostPort}:${containerPort}/${protocol ?? "tcp"}`)
		.join(",");

	try {
		await $$({
			// talosctl also merges the cluster into this kubeconfig; keep it out of the default one.
			env: { KUBECONFIG: cluster.kubeconfig },
		})`talosctl cluster create docker ${[
			"--name",
			clusterName,
			"--state",
			stateDir,
			"--talosconfig-destination",
			cluster.talosconfig,
			"--workers",
			`${config?.workers ?? 1}`,
			...optional("--image", config?.image),
			...optional("--kubernetes-version", config?.kubernetesVersion),
			...optional("--cpus-controlplanes", config?.cpusControlPlanes),
			...optional("--cpus-workers", config?.cpusWorkers),
			...optional("--memory-controlplanes", config?.memoryControlPlanes),
			...optional("--memory-workers", config?.memoryWorkers),
			...(ports ? ["--exposed-ports", ports] : []),
			...optional("--subnet", config?.subnet),
			...patches.flatMap((patch) => ["--config-patch", patchArg(patch)]),
			...(config?.configPatchesControlPlanes ?? []).flatMap((patch) => [
				"--config-patch-controlplanes",
				patchArg(patch),
			]),
			...(config?.configPatchesWorkers ?? []).flatMap((patch) => ["--config-patch-workers", patchArg(patch)]),
			...extraArgs,
		]}`;
	} catch (e) {
		// Leave nothing behind for a retry to trip over.
		await deleteTalosCluster(clusterName, config);
		throw e;
	}

	if (registry) {
		// The cluster's network only exists once talosctl has created it. containerd retries pulls, so pods started
		// before this simply wait.
		await $`docker network connect ${clusterName} ${registry.name}`;
	}

	// talosctl wrote the kubeconfig, pointing at the API server's port published on 127.0.0.1.
	logger.info(`Cluster kubeconfig: ${cluster.kubeconfig} (context ${cluster.kubeContext}).`);
	return cluster;
}
