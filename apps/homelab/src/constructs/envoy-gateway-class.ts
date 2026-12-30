import { Chart, JsonPatch } from "cdk8s";
import { Construct } from "constructs";
import {
	EnvoyProxy,
	EnvoyProxySpecProviderKubernetesEnvoyServiceExternalTrafficPolicy,
	EnvoyProxySpecProviderKubernetesEnvoyServiceType,
	EnvoyProxySpecProviderType,
	EnvoyProxySpecTelemetryAccessLogSettingsFormatType,
	EnvoyProxySpecTelemetryAccessLogSettingsSinksType,
	EnvoyProxySpecTelemetryTracingProviderType,
} from "../imports/gateway.envoyproxy.io";
import { GatewayClass } from "../imports/gateway.networking.k8s.io";
import { generateName } from "../utils/generate-name";

/** An OTLP gRPC endpoint, as a Service. */
export interface OTLPServiceRef {
	name: string;
	namespace: string;
	port: number;
}
/**
 * The port of every public Gateway's listeners. Merged Gateways share one Service, so it's open on the LAN address
 * too: a `CiliumNetworkPolicy` on the Envoy pods only lets the tunnel's pods reach it.
 */
export const PUBLIC_PORT = 8443;
/** The ports of every LAN Gateway's listeners (`VirtualHost`'s defaults). */
export const LAN_PORTS = [80, 443];

/** The port Envoy listens on inside its pod for a listener's port: Envoy Gateway moves privileged ports up by 10000. */
export function envoyContainerPort(port: number) {
	return port < 1024 ? port + 10000 : port;
}

/**
 * The gateway class every `VirtualHost` uses: an Envoy on every node, merging all their Gateways, behind one
 * LoadBalancer Service.
 */
export class EnvoyGatewayClass extends Construct {
	daemonSetRef: { name: string; namespace?: string };
	serviceRef: { name: string; namespace?: string };

	envoyProxyConfiguration: EnvoyProxy;
	gatewayClass: GatewayClass;
	/** The label Envoy Gateway puts on the class's Envoy pods and its Service. */
	readonly ownerLabel: { key: string; value: string };

	constructor(scope: Construct, id: string) {
		super(scope, id);

		this.daemonSetRef = this.serviceRef = {
			name: generateName(this, "default"),
			namespace: Chart.of(this).namespace,
		};
		this.envoyProxyConfiguration = new EnvoyProxy(this, "envoy-proxy-configuration", {
			spec: {
				mergeGateways: true,
				provider: {
					type: EnvoyProxySpecProviderType.KUBERNETES,
					kubernetes: {
						// An Envoy on every node, so the Service can keep `externalTrafficPolicy: Local`: whichever node
						// answers for the LoadBalancer address (L2 announcements) has an Envoy, which then sees the client's
						// address. With `Cluster`, traffic to another node's Envoy is SNATed. Cilium's L2 announcements
						// otherwise refuse `Local`, since a node without the Service's pods would drop the traffic.
						envoyDaemonSet: {
							name: this.daemonSetRef.name,
						},
						envoyService: {
							name: this.serviceRef.name,
							type: EnvoyProxySpecProviderKubernetesEnvoyServiceType.LOAD_BALANCER,
							externalTrafficPolicy:
								EnvoyProxySpecProviderKubernetesEnvoyServiceExternalTrafficPolicy.LOCAL,
						},
					},
				},
				telemetry: {
					accessLog: {
						settings: [
							{
								format: {
									type: EnvoyProxySpecTelemetryAccessLogSettingsFormatType.JSON,
									json: {
										// TODO: Add JSON fields for access logging.
									},
								},
								sinks: [
									{
										type: EnvoyProxySpecTelemetryAccessLogSettingsSinksType.FILE,
										file: {
											path: "/dev/stdout",
										},
									},
								],
							},
						],
					},
					metrics: {
						enableRequestResponseSizesStats: true,
						enableVirtualHostStats: true,
					},
				},
			},
		});

		this.gatewayClass = new GatewayClass(this, "default", {
			spec: {
				controllerName: "gateway.envoyproxy.io/gatewayclass-controller",
				parametersRef: {
					name: this.envoyProxyConfiguration.name,
					kind: this.envoyProxyConfiguration.kind,
					group: this.envoyProxyConfiguration.apiGroup,
					namespace: Chart.of(this).namespace,
				},
			},
		});
		this.ownerLabel = { key: "gateway.envoyproxy.io/owning-gatewayclass", value: this.gatewayClass.name };
	}

	/**
	 * Sends a span for every request to `endpoint`, and propagates the trace context to the backend, so apps that trace
	 * continue the gateway's trace. A backend in another namespace needs a `ReferenceGrant` from this `EnvoyProxy`.
	 *
	 * @param samplingRate The percentage of requests traced.
	 */
	traceTo(endpoint: OTLPServiceRef, samplingRate = 100) {
		this.envoyProxyConfiguration.addJsonPatch(
			JsonPatch.add("/spec/telemetry/tracing", {
				samplingRate,
				provider: {
					type: EnvoyProxySpecTelemetryTracingProviderType.OPEN_TELEMETRY,
					serviceName: "envoy",
					backendRefs: [endpoint],
				},
			}),
		);
	}
}
