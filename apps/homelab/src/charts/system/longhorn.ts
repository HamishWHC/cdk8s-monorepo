import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import type { EnvoyGatewayClass } from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import { HTTPGateway } from "../../constructs/http-gateway";
import { HttpRoute } from "../../imports/gateway.networking.k8s.io";
import { KubeStorageClass } from "../../imports/k8s";
import type { DualAccess } from "../../utils/dual-access";
import { makeHostname } from "../../utils/hostnames";
import type { StorageClassName } from "../../utils/storage-class-names";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "1.13.1";

export interface LonghornChartProps extends Omit<NamespacedChartProps, "namespace"> {
	/** The system charts are still being built, so the gateway classes come through props. */
	gatewayClasses: DualAccess<EnvoyGatewayClass>;
	/** prometheus-operator's CRDs: with them (`features.monitoring`), the chart adds its monitors. */
	monitoringCRDs?: HelmRelease;
}

/**
 * Longhorn: replicated volumes on each R730's second SSD (the `longhorn` Talos volume, docs/talos.md#disks), as the
 * storage class `replicated`. Real cluster only: local clusters use a hostpath class under that name (openebs.ts).
 */
export class LonghornChart extends Chart {
	release: HelmRelease;
	storageClass: KubeStorageClass;
	readonly hostname: string;
	gateway: HTTPGateway;
	route: HttpRoute;

	constructor(scope: Construct, id: string, props: LonghornChartProps) {
		super(scope, id, { ...props, namespace: "longhorn-system" });
		// Longhorn's manager and engines are privileged, which Talos's default PodSecurity level (baseline) forbids.
		addNamespace(this, { name: "longhorn-system", labels: { "pod-security.kubernetes.io/enforce": "privileged" } });

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://charts.longhorn.io" },
			chart: "longhorn",
			version: VERSION,
			dependsOn: props.monitoringCRDs ? [props.monitoringCRDs] : undefined,
			// The chart's CRDs are templates with no switch, so Helm installs them, unlike other charts'.
			values: {
				// Our own `replicated` class instead (below).
				persistence: { createStorageClass: false, defaultClass: false },
				metrics: { serviceMonitor: { enabled: props.monitoringCRDs !== undefined } },
				defaultSettings: {
					defaultDataPath: "/var/mnt/longhorn",
					// Only on nodes labelled for it (talos/patches/metal.yaml): those with the second SSD.
					createDefaultDiskLabeledNodes: true,
					defaultReplicaCount: 3,
					// Reschedule a dead node's pods, so their volumes can attach elsewhere.
					nodeDownPodDeletionPolicy: "delete-both-statefulset-and-deployment-pod",
				},
			},
		});

		this.storageClass = new KubeStorageClass(this, "replicated", {
			metadata: { name: "replicated" satisfies StorageClassName },
			provisioner: "driver.longhorn.io",
			allowVolumeExpansion: true,
			reclaimPolicy: "Delete",
			volumeBindingMode: "Immediate",
			parameters: {
				numberOfReplicas: "3",
				// Keep a replica on the node using the volume when possible, for local reads.
				dataLocality: "best-effort",
				staleReplicaTimeout: "30",
				fsType: "ext4",
			},
		});

		this.hostname = makeHostname(this, "longhorn", "main");
		this.gateway = new HTTPGateway(this, "gateway", {
			hostnames: [this.hostname],
			gatewayClasses: props.gatewayClasses,
		});
		this.route = new HttpRoute(this, "route", {
			spec: {
				parentRefs: this.gateway.refs.https,
				rules: [{ backendRefs: [{ name: "longhorn-frontend", port: 80 }] }],
			},
		});
	}
}
