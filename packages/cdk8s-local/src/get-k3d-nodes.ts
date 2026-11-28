import { $ } from "bun";

export interface HostBinding {
	HostIp: string;
	HostPort: string;
}

export interface K3dNode {
	name: string;
	role: "server" | "agent" | "loadbalancer" | "registry";
	portMappings: Record<string, HostBinding[]>;
	runtimeLabels?: Record<string, string>;
}

/**
 * Lists the nodes (including the load balancer and registry) of one k3d cluster.
 *
 * `k3d node list` returns nodes from every cluster, so nodes are filtered on their `k3d.cluster` label.
 */
export async function getK3dNodes(clusterName: string): Promise<K3dNode[]> {
	const nodes: K3dNode[] = await $`k3d node list -o json`.json();
	return nodes.filter((node) => node.runtimeLabels?.["k3d.cluster"] === clusterName);
}
