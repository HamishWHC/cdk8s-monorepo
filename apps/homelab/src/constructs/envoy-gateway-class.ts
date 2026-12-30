import { Chart, JsonPatch } from "cdk8s";
import { Construct } from "constructs";
import {
	EnvoyProxy,
	EnvoyProxySpecProviderKubernetesEnvoyServiceType,
	EnvoyProxySpecProviderType,
	EnvoyProxySpecTelemetryAccessLogSettingsFormatType,
	EnvoyProxySpecTelemetryAccessLogSettingsSinksType,
	EnvoyProxySpecTelemetryTracingProviderType,
} from "../imports/gateway.envoyproxy.io";
import { GatewayClass } from "../imports/gateway.networking.k8s.io";
import { generateName } from "../utils/generate-name";

export interface EnvoyGatewayClassProps {
	mode: "external" | "internal";
}

/** An OTLP gRPC endpoint, as a Service. */
export interface OTLPServiceRef {
	name: string;
	namespace: string;
	port: number;
}
export class EnvoyGatewayClass extends Construct {
	readonly mode: EnvoyGatewayClassProps["mode"];
	deploymentRef: { name: string; namespace?: string };
	serviceRef: { name: string; namespace?: string };

	envoyProxyConfiguration: EnvoyProxy;
	gatewayClass: GatewayClass;

	constructor(scope: Construct, id: string, props: EnvoyGatewayClassProps) {
		super(scope, id);
		this.mode = props.mode;

		this.deploymentRef = this.serviceRef = {
			name: generateName(this, "default"),
			namespace: Chart.of(this).namespace,
		};
		this.envoyProxyConfiguration = new EnvoyProxy(this, "envoy-proxy-configuration", {
			spec: {
				mergeGateways: true,
				provider: {
					type: EnvoyProxySpecProviderType.KUBERNETES,
					kubernetes: {
						envoyDeployment: {
							name: this.deploymentRef.name,
						},
						envoyService: {
							name: this.serviceRef.name,
							type:
								props.mode === "external"
									? EnvoyProxySpecProviderKubernetesEnvoyServiceType.LOAD_BALANCER
									: EnvoyProxySpecProviderKubernetesEnvoyServiceType.CLUSTER_IP,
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
					serviceName: `envoy-${this.mode}`,
					backendRefs: [endpoint],
				},
			}),
		);
	}
}
