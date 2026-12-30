import { Chart, Include, JsonPatch } from "cdk8s";
import type { Construct } from "constructs";
import {
	EnvoyGatewayClass,
	envoyContainerPort,
	LAN_PORTS,
	PUBLIC_PORT,
	type OTLPServiceRef,
} from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import { LANOnlyFallback } from "../../constructs/lan-only-fallback";
import {
	CiliumNetworkPolicy,
	CiliumNetworkPolicySpecIngressFromEntities,
	CiliumNetworkPolicySpecIngressToPortsPortsProtocol,
} from "../../imports/network-policy-cilium.io";
import type { PodSelector } from "../../utils/types";
import { PodMonitor } from "../../imports/monitoring.coreos.com";
import { getConfig } from "../../schema/config";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "v1.6.0";
const CRDS_URL = `https://github.com/envoyproxy/gateway/releases/download/${VERSION}/envoy-gateway-crds.yaml`;
// The Gateway API version and channel Envoy Gateway's own install manifest bundles.
const GATEWAY_API_VERSION = "v1.4.0";
const GATEWAY_API_CRDS_URL = `https://github.com/kubernetes-sigs/gateway-api/releases/download/${GATEWAY_API_VERSION}/experimental-install.yaml`;

/** Where the tunnel's `cloudflared` pods run, the only ones allowed to reach the public port. */
export const TUNNEL_NAMESPACE = "cloudflare-tunnel";
export const TUNNEL_POD_LABELS = { "app.kubernetes.io/name": "cloudflared" };
const ENVOY_METRICS_PORT = 19001;
const TCP = CiliumNetworkPolicySpecIngressToPortsPortsProtocol.TCP;

/** A policy's `toPorts` for listeners on these ports. */
function tcp(...ports: number[]) {
	return [{ ports: ports.map((port) => ({ port: String(envoyContainerPort(port)), protocol: TCP })) }];
}

export class EnvoyGatewayChart extends Chart {
	gatewayAPICRDs: Include;
	crds: Include;
	release: HelmRelease;

	gatewayClass: EnvoyGatewayClass;
	/**
	 * What may reach the Envoy pods. Merged Gateways share one Service, so the public port is open on the LAN address
	 * too: only the tunnel may use it.
	 */
	ingressPolicy: CiliumNetworkPolicy;
	/** The public catch-all: the "LAN or VPN only" page. */
	lanOnly: LANOnlyFallback;
	/** The controller's metrics and every gateway's Envoy's, with `features.monitoring`. */
	controllerMonitor?: PodMonitor;
	proxyMonitor?: PodMonitor;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.gatewayAPICRDs = new Include(this, "gateway-api-crds", { url: GATEWAY_API_CRDS_URL });
		this.crds = new Include(this, "crds", { url: CRDS_URL });

		this.release = new HelmRelease(this, "default", {
			repository: { oci: "oci://docker.io/envoyproxy/gateway-helm" },
			version: VERSION,
			releaseName: "envoy-gateway",
		});

		this.gatewayClass = new EnvoyGatewayClass(this, "gateway-class");
		this.ingressPolicy = this.createIngressPolicy();
		this.lanOnly = new LANOnlyFallback(this, "lan-only", {
			domain: getConfig(this).domains.main.domain,
			gatewayClass: this.gatewayClass,
		});

		if (getConfig(this).features.monitoring.enable) {
			this.controllerMonitor = new PodMonitor(this, "controller-monitor", {
				metadata: { name: "envoy-gateway" },
				spec: {
					selector: { matchLabels: { "control-plane": "envoy-gateway" } },
					podMetricsEndpoints: [{ port: "metrics" }],
				},
			});
			// The Envoys run in this namespace, whichever namespace their Gateway is in.
			this.proxyMonitor = new PodMonitor(this, "proxy-monitor", {
				metadata: { name: "envoy" },
				spec: {
					selector: {
						matchLabels: {
							"app.kubernetes.io/component": "proxy",
							"app.kubernetes.io/managed-by": "envoy-gateway",
						},
					},
					podMetricsEndpoints: [{ port: "metrics", path: "/stats/prometheus" }],
				},
			});
		}
	}

	/**
	 * An allow-list for the Envoy pods: the LAN ports from anywhere (LAN and VPN clients through the LoadBalancer, and
	 * pods resolving app hostnames to it), and the public port only from `cloudflared`. Probes come from the node, which
	 * Cilium always allows. `allowScrapesFrom` adds Prometheus.
	 */
	private createIngressPolicy() {
		return new CiliumNetworkPolicy(this, "ingress", {
			metadata: {},
			spec: {
				endpointSelector: {
					matchLabels: {
						"app.kubernetes.io/component": "proxy",
						"app.kubernetes.io/managed-by": "envoy-gateway",
						"gateway.envoyproxy.io/owning-gatewayclass": this.gatewayClass.gatewayClass.name,
					},
				},
				ingress: [
					{ fromEntities: [CiliumNetworkPolicySpecIngressFromEntities.ALL], toPorts: tcp(...LAN_PORTS) },
					{
						fromEndpoints: [
							{
								matchLabels: {
									"k8s:io.kubernetes.pod.namespace": TUNNEL_NAMESPACE,
									...TUNNEL_POD_LABELS,
								},
							},
						],
						toPorts: tcp(PUBLIC_PORT),
					},
				],
			},
		});
	}

	/** Lets these pods scrape every Envoy's metrics (`proxyMonitor`). */
	allowScrapesFrom(pods: PodSelector) {
		this.ingressPolicy.addJsonPatch(
			JsonPatch.add("/spec/ingress/-", {
				fromEndpoints: [{ matchLabels: { "k8s:io.kubernetes.pod.namespace": pods.namespace, ...pods.labels } }],
				toPorts: tcp(ENVOY_METRICS_PORT),
			}),
		);
	}

	/** Traces every request through the gateway (see `EnvoyGatewayClass.traceTo`). */
	traceTo(endpoint: OTLPServiceRef) {
		this.gatewayClass.traceTo(endpoint);
	}
}
