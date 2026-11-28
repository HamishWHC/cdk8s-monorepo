import { getK3dNodes } from "./get-k3d-nodes";

export interface RegistryInfo {
	/**
	 * The registry's container name, which is also its hostname inside the cluster's Docker network.
	 */
	name: string;
	/**
	 * The host port the registry is published on.
	 */
	port: number;
	/**
	 * The address to push images to from the host, and to reference them by in manifests (`localhost:<port>`).
	 *
	 * Docker only treats `localhost` and `127.0.0.1` registries as insecure (plain HTTP) by default, so pushing to
	 * `<name>:<port>` fails even though the name resolves to localhost. The cluster's nodes are configured with a
	 * mirror from this address to the registry container, so images referenced by it can be pulled in the cluster.
	 */
	pushAddress: string;
}

export function registryInfo(name: string, port: number): RegistryInfo {
	return { name, port, pushAddress: `localhost:${port}` };
}

export async function getRegistry(clusterName: string): Promise<RegistryInfo | null> {
	const nodes = await getK3dNodes(clusterName);
	const registryNode = nodes.find((node) => node.role === "registry");
	if (!registryNode) {
		return null;
	}

	const registryBindings = registryNode.portMappings["5000/tcp"];
	if (!registryBindings || registryBindings.length === 0) {
		return null;
	}

	return registryInfo(registryNode.name, parseInt(registryBindings[0]!.HostPort));
}
