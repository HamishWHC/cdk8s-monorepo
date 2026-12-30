import { Chart, Include } from "cdk8s";
import type { Construct } from "constructs";
import { EnvoyGatewayClass, PUBLIC_PORT, type OTLPServiceRef } from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import { LANOnlyFallback } from "../../constructs/lan-only-fallback";
import {
	CiliumNetworkPolicy,
	CiliumNetworkPolicySpecIngressDenyFromEndpointsMatchExpressionsOperator,
	CiliumNetworkPolicySpecIngressDenyFromEntities,
	CiliumNetworkPolicySpecIngressDenyToPortsPortsProtocol,
} from "../../imports/cilium.io";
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

export class EnvoyGatewayChart extends Chart {
	gatewayAPICRDs: Include;
	crds: Include;
	release: HelmRelease;

	gatewayClass: EnvoyGatewayClass;
	/** Keeps everything but the tunnel off the public port, which merged Gateways open on the LAN address too. */
	publicPortPolicy: CiliumNetworkPolicy;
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
		this.publicPortPolicy = this.createPublicPortPolicy();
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
	 * Denies the public port to everyone but `cloudflared`'s pods, and changes nothing else: deny rules can't make
	 * exceptions, so it denies every other identity, and turns off the default deny an ingress policy would bring.
	 */
	private createPublicPortPolicy() {
		const toPorts = [
			{
				ports: [
					{
						port: String(PUBLIC_PORT),
						protocol: CiliumNetworkPolicySpecIngressDenyToPortsPortsProtocol.TCP,
					},
				],
			},
		];
		const Entities = CiliumNetworkPolicySpecIngressDenyFromEntities;
		const { NOT_IN } = CiliumNetworkPolicySpecIngressDenyFromEndpointsMatchExpressionsOperator;
		return new CiliumNetworkPolicy(this, "public-port", {
			metadata: {},
			spec: {
				endpointSelector: {
					matchLabels: {
						"app.kubernetes.io/component": "proxy",
						"app.kubernetes.io/managed-by": "envoy-gateway",
						"gateway.envoyproxy.io/owning-gatewayclass": this.gatewayClass.gatewayClass.name,
					},
				},
				enableDefaultDeny: { ingress: false, egress: false },
				ingressDeny: [
					{
						// Outside the cluster (the LAN, through the LoadBalancer), nodes, and anything unmanaged.
						fromEntities: [
							Entities.WORLD,
							Entities.HOST,
							Entities.REMOTE_HYPHEN_NODE,
							Entities.KUBE_HYPHEN_APISERVER,
							Entities.INGRESS,
							Entities.UNMANAGED,
							Entities.INIT,
							Entities.HEALTH,
						],
						toPorts,
					},
					{
						// Pods in any other namespace.
						fromEndpoints: [
							{
								matchExpressions: [
									{
										key: "k8s:io.kubernetes.pod.namespace",
										operator: NOT_IN,
										values: [TUNNEL_NAMESPACE],
									},
								],
							},
						],
						toPorts,
					},
					{
						// Pods in the tunnel's namespace that aren't cloudflared.
						fromEndpoints: [
							{
								matchLabels: { "k8s:io.kubernetes.pod.namespace": TUNNEL_NAMESPACE },
								matchExpressions: Object.entries(TUNNEL_POD_LABELS).map(([key, value]) => ({
									key,
									operator: NOT_IN,
									values: [value],
								})),
							},
						],
						toPorts,
					},
				],
			},
		});
	}

	/** Traces every request through the gateway (see `EnvoyGatewayClass.traceTo`). */
	traceTo(endpoint: OTLPServiceRef) {
		this.gatewayClass.traceTo(endpoint);
	}
}
