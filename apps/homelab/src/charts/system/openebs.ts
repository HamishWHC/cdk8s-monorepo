import { Chart, Helm, type ChartProps } from "cdk8s";
import type { Construct } from "constructs";
import type { StorageClassName } from "../../utils/storage-class-names";
import { addNamespace } from "./namespaces";

const VERSION = "4.6.2";

export class OpenEBSChart extends Chart {
	release: Helm;

	constructor(scope: Construct, id: string, props_: Omit<ChartProps, "namespace">) {
		const props = { ...props_, namespace: "openebs" };
		super(scope, id, props);
		// The hostpath provisioner's helper pods mount host paths, which Talos's default PodSecurity level (baseline) forbids.
		addNamespace(this, { name: props.namespace, labels: { "pod-security.kubernetes.io/enforce": "privileged" } });

		this.release = new Helm(this, "default", {
			chart: "openebs/openebs",
			version: VERSION,
			namespace: props.namespace,
			helmFlags: ["--include-crds"],
			values: {
				// Node-local volumes, on each node's `local-hostpath` Talos user volume (talos/patches/metal.yaml; a directory
				// on the local cluster, talos/patches/local.yaml).
				"localpv-provisioner": {
					hostpathClass: {
						name: "local-path" satisfies StorageClassName,
						basePath: "/var/mnt/local-hostpath",
						isDefaultClass: true,
					},
				},
				engines: {
					local: {
						lvm: {
							enabled: false,
						},
						zfs: {
							enabled: false,
						},
					},
					replicated: {
						mayastor: {
							enabled: false,
						},
					},
				},
				loki: {
					enabled: false,
				},
				alloy: {
					enabled: false,
				},
				"openebs-crds": {
					csi: {
						volumeSnapshots: {
							enabled: false,
						},
					},
				},
			},
		});
	}
}
