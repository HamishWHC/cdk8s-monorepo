import { Chart, type ChartProps } from "cdk8s";
import { Construct } from "constructs";
import type { EnvoyGatewayClass } from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import { HTTPGateway } from "../../constructs/http-gateway";
import { HttpRoute } from "../../imports/gateway.networking.k8s.io";
import { getConfig } from "../../schema/config";
import { makeHostname } from "../../utils/hostnames";
import { addNamespace } from "./namespaces";
import type { DualAccess } from "../../utils/dual-access";

const VERSION = "1.20.6";

export interface CiliumChartProps extends Omit<ChartProps, "namespace"> {
	/** prometheus-operator's CRDs, for Cilium's ServiceMonitors (with `features.monitoring`). */
	monitoringCRDs?: HelmRelease;
}

export class CiliumChart extends Chart {
	release: HelmRelease;
	gateway?: HTTPGateway;
	route?: HttpRoute;

	constructor(scope: Construct, id: string, { monitoringCRDs, ...props_ }: CiliumChartProps) {
		const props = { ...props_, namespace: "kube-system" };
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		const {
			features: { monitoring },
		} = getConfig(this);

		// Cilium creates its own CRDs when it starts.
		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://helm.cilium.io/" },
			chart: "cilium",
			version: VERSION,
			dependsOn: monitoringCRDs ? [monitoringCRDs] : undefined,
			values: {
				// Talos's recommended values (https://docs.siderolabs.com/kubernetes-guides/cni/deploying-cilium): Cilium
				// replaces kube-proxy (disabled in talos/patches/controlplane.yaml) and reaches the API server through KubePrism,
				// Talos's per-node API load balancer, which works before Cilium does.
				ipam: { mode: "kubernetes" },
				kubeProxyReplacement: true,
				k8sServiceHost: "localhost",
				k8sServicePort: 7445,
				// Talos mounts cgroup v2 itself, and doesn't allow SYS_MODULE.
				cgroup: { autoMount: { enabled: false }, hostRoot: "/sys/fs/cgroup" },
				securityContext: {
					capabilities: {
						ciliumAgent: [
							"CHOWN",
							"KILL",
							"NET_ADMIN",
							"NET_RAW",
							"IPC_LOCK",
							"SYS_ADMIN",
							"SYS_RESOURCE",
							"DAC_OVERRIDE",
							"FOWNER",
							"SETGID",
							"SETUID",
						],
						cleanCiliumState: ["NET_ADMIN", "SYS_ADMIN", "SYS_RESOURCE"],
					},
				},
				// LoadBalancer Services get node addresses (so the local cluster's published ports reach them).
				// TODO: on the real cluster, LB IPAM with L2 announcements and a pool on the Homelab VLAN may be better.
				nodeIPAM: {
					enabled: true,
				},
				defaultLBServiceIPAM: "nodeipam",
				dashboards: {
					enabled: monitoring.enable,
					annotations: {
						grafana_folder: "cilium",
					},
				},
				prometheus: {
					enabled: monitoring.enable,
					serviceMonitor: {
						enabled: monitoring.enable,
						trustCRDsExist: true,
					},
				},
				operator: {
					replicas: 1,
					dashboards: {
						enabled: monitoring.enable,
						annotations: {
							grafana_folder: "cilium-operator",
						},
					},
					prometheus: {
						enabled: monitoring.enable,
						serviceMonitor: {
							enabled: monitoring.enable,
						},
					},
				},
				hubble: {
					enabled: monitoring.enable,
					ui: {
						enabled: monitoring.enable,
					},
					relay: {
						enabled: monitoring.enable,
						prometheus: {
							enabled: monitoring.enable,
							serviceMonitor: {
								enabled: monitoring.enable,
							},
						},
					},
					metrics: {
						enabled: monitoring.enable
							? [
									"dns",
									"drop",
									"tcp",
									"flow",
									"port-distribution",
									"icmp",
									"httpV2:exemplars=true;labelsContext=source_ip,source_namespace,source_workload,destination_ip,destination_namespace,destination_workload,traffic_direction",
								]
							: null,
						dashboards: {
							enabled: monitoring.enable,
							annotations: {
								grafana_folder: "cilium-hubble",
							},
						},
						serviceMonitor: {
							enabled: monitoring.enable,
						},
					},
				},
			},
		});
	}

	addGatewayAndRoute(gatewayClasses?: DualAccess<EnvoyGatewayClass>) {
		const config = getConfig(this);
		if (config.features.monitoring.enable) {
			this.gateway = new HTTPGateway(this, "hubble-ui-gateway", {
				hostnames: [makeHostname(this, "hubble", "main")],
				gatewayClasses,
			});
			this.route = new HttpRoute(this, "hubble-ui-route", {
				spec: {
					parentRefs: this.gateway.refs.https,
					rules: [
						{
							backendRefs: [
								{
									name: "hubble-ui",
									kind: "Service",
									port: 80,
								},
							],
						},
					],
				},
			});
		}
	}
}
