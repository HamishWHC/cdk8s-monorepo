import { Chart, type ChartProps } from "cdk8s";
import { Construct } from "constructs";
import type { EnvoyGatewayClass } from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import { VirtualHost } from "../../constructs/virtual-host";
import { HttpRoute } from "../../imports/gateway.networking.k8s.io";
import { CiliumL2AnnouncementPolicy } from "../../imports/l2-announcement-cilium.io";
import {
	CiliumLoadBalancerIpPool,
	CiliumLoadBalancerIpPoolSpecServiceSelectorMatchExpressionsOperator,
} from "../../imports/lb-ipam-cilium.io";
import { getConfig } from "../../schema/config";
import { makeHostname } from "../../utils/hostnames";
import { addNamespace } from "./namespaces";

const VERSION = "1.20.6";

export interface CiliumChartProps extends Omit<ChartProps, "namespace"> {
	/** prometheus-operator's CRDs, for Cilium's ServiceMonitors (with `features.monitoring`). */
	monitoringCRDs?: HelmRelease;
}

export class CiliumChart extends Chart {
	release: HelmRelease;
	/** With `network.loadBalancer`: the gateway's one-address pool, the rest of the range, and ARP announcements. */
	gatewayPool?: CiliumLoadBalancerIpPool;
	lbPool?: CiliumLoadBalancerIpPool;
	l2Policy?: CiliumL2AnnouncementPolicy;
	vhost?: VirtualHost;
	route?: HttpRoute;

	constructor(scope: Construct, id: string, { monitoringCRDs, ...props_ }: CiliumChartProps) {
		const props = { ...props_, namespace: "kube-system" };
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		const {
			features: { monitoring },
			network: { loadBalancer },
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
				// With `network.loadBalancer`, LoadBalancer Services get addresses from the pools below, announced with ARP
				// from one node each (a lease per Service; the default 10 QPS is shared with everything else the agent
				// does). Without it, they get node addresses, so the local cluster's published ports reach them.
				...(loadBalancer
					? { l2announcements: { enabled: true }, k8sClientRateLimit: { qps: 20, burst: 40 } }
					: { nodeIPAM: { enabled: true }, defaultLBServiceIPAM: "nodeipam" }),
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

	/**
	 * With `network.loadBalancer`: the gateway's Service gets its own one-address pool (`gatewayAddress`), so the LAN
	 * firewall can allow guests to it alone. Every other LoadBalancer Service gets the rest of the range.
	 */
	addLoadBalancerPools(gatewayClass: EnvoyGatewayClass) {
		const { loadBalancer } = getConfig(this).network;
		if (!loadBalancer) {
			return;
		}
		const { range, gatewayAddress, interfaces } = loadBalancer;
		const { key, value } = gatewayClass.ownerLabel;
		this.gatewayPool = new CiliumLoadBalancerIpPool(this, "gateway-pool", {
			metadata: {},
			spec: {
				blocks: [{ start: gatewayAddress, stop: gatewayAddress }],
				serviceSelector: { matchLabels: { [key]: value } },
			},
		});
		this.lbPool = new CiliumLoadBalancerIpPool(this, "lb-pool", {
			metadata: {},
			spec: {
				// Cilium refuses overlapping pools, so this one is the range without the gateway's address.
				blocks: rangeWithout(range, gatewayAddress),
				serviceSelector: {
					matchExpressions: [
						{
							key,
							operator: CiliumLoadBalancerIpPoolSpecServiceSelectorMatchExpressionsOperator.NOT_IN,
							values: [value],
						},
					],
				},
			},
		});
		this.l2Policy = new CiliumL2AnnouncementPolicy(this, "l2-announcements", {
			metadata: {},
			spec: { interfaces, loadBalancerIPs: true },
		});
	}

	addVirtualHostAndRoute(gatewayClass?: EnvoyGatewayClass) {
		const config = getConfig(this);
		if (config.features.monitoring.enable) {
			this.vhost = new VirtualHost(this, "hubble-ui-vhost", {
				hostnames: [makeHostname(this, "hubble", "main")],
				gatewayClass,
			});
			this.route = new HttpRoute(this, "hubble-ui-route", {
				spec: {
					parentRefs: this.vhost.refs.https,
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

function ipv4ToNumber(ip: string) {
	return ip.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
}

function numberToIPv4(n: number) {
	return [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join(".");
}

/** `range`'s addresses, minus `address`, as at most two blocks. */
export function rangeWithout(range: { start: string; stop: string }, address: string) {
	const start = ipv4ToNumber(range.start);
	const stop = ipv4ToNumber(range.stop);
	const excluded = ipv4ToNumber(address);
	if (excluded < start || excluded > stop) {
		throw new Error(`${address} isn't in the LoadBalancer range ${range.start}–${range.stop}`);
	}
	const blocks: [number, number][] = [
		[start, excluded - 1],
		[excluded + 1, stop],
	];
	return blocks
		.filter(([from, to]) => from <= to)
		.map(([from, to]) => ({ start: numberToIPv4(from), stop: numberToIPv4(to) }));
}
