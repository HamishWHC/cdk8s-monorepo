import { Chart, JsonPatch, type ChartProps } from "cdk8s";
import { ConfigMap, Deployment, Probe, Protocol, Volume } from "cdk8s-plus-37";
import type { Construct } from "constructs";
import { stringify } from "yaml";
import { PUBLIC_PORT, type EnvoyGatewayClass } from "../../constructs/envoy-gateway-class";
import { SharedSecret } from "../../constructs/shared-secret";
import { PodMonitor } from "../../imports/monitoring.coreos.com";
import {
	CiliumNetworkPolicy,
	CiliumNetworkPolicySpecIngressToPortsPortsProtocol,
} from "../../imports/network-policy-cilium.io";
import { getConfig } from "../../schema/config";
import { containerDefaults } from "../../utils/container-defaults";
import { workloadDefaults } from "../../utils/pod-defaults";
import type { PodSelector } from "../../utils/types";
import { TUNNEL_NAMESPACE, TUNNEL_POD_LABELS } from "./envoy-gateway";
import { addNamespace } from "./namespaces";
import { reloadOnChange } from "./reloader";

const IMAGE = "cloudflare/cloudflared:2026.12.2";
const METRICS_PORT = 2000;
const CONFIG_DIR = "/etc/cloudflared";

export interface CloudflareTunnelChartProps extends Omit<ChartProps, "namespace"> {
	gatewayClass: EnvoyGatewayClass;
}

/**
 * `cloudflared`, connecting out to the Cloudflare tunnel that apps/edge creates. Every request goes to the Envoy
 * Service's public port, which only these pods may reach: public apps answer there, and LAN-only apps' hostnames get
 * the LAN-only page. Only hostnames with a public record (`VirtualHost`'s DNSEndpoints) ever reach the tunnel.
 */
export class CloudflareTunnelChart extends Chart {
	/** From the 1Password item `cloudflare-tunnel`, which apps/edge's deploy writes: the token and the tunnel's ID. */
	tunnel: SharedSecret<"token" | "tunnelId">;
	config: ConfigMap;
	deployment: Deployment;
	/** Nothing connects to cloudflared but Prometheus (`allowScrapesFrom`). */
	ingress: CiliumNetworkPolicy;
	monitor?: PodMonitor;

	constructor(scope: Construct, id: string, { gatewayClass, ...props_ }: CloudflareTunnelChartProps) {
		const props = { ...props_, namespace: TUNNEL_NAMESPACE };
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.tunnel = SharedSecret.onePassword(this, "cloudflare-tunnel", { keys: ["token", "tunnelId"] });
		const tunnel = this.tunnel.copyToNamespace(this, "tunnel");

		const envoy = gatewayClass.serviceRef;
		this.config = new ConfigMap(this, "config", {
			data: {
				// Locally managed, so the tunnel's routing lives with the Envoy Service it points at.
				"config.yaml": stringify({
					ingress: [
						{
							service: `https://${envoy.name}.${envoy.namespace}.svc.cluster.local:${PUBLIC_PORT}`,
							originRequest: {
								// The request's hostname as the TLS server name, so Envoy picks that hostname's listener (and
								// certificate, which cloudflared then verifies).
								matchSNItoHost: true,
								http2Origin: true,
							},
						},
					],
				}),
			},
		});

		this.deployment = new Deployment(this, "cloudflared", {
			replicas: 2,
			containers: [
				{
					name: "cloudflared",
					image: IMAGE,
					args: [
						"tunnel",
						"--no-autoupdate",
						"--config",
						`${CONFIG_DIR}/config.yaml`,
						"--metrics",
						`0.0.0.0:${METRICS_PORT}`,
						"run",
					],
					envVariables: { TUNNEL_TOKEN: tunnel.envValue("token") },
					ports: [{ name: "metrics", number: METRICS_PORT, protocol: Protocol.TCP }],
					readiness: Probe.fromHttpGet("/ready", { port: METRICS_PORT }),
					liveness: Probe.fromHttpGet("/ready", { port: METRICS_PORT, failureThreshold: 6 }),
					volumeMounts: [
						{
							path: CONFIG_DIR,
							volume: Volume.fromConfigMap(this, "config-volume", this.config),
							readOnly: true,
						},
					],
					// The image's own non-root user.
					securityContext: { user: 65532, group: 65532 },
					...containerDefaults(this),
				},
			],
			...workloadDefaults(this),
		});
		// The Envoy pods' policy lets these labels reach the public port.
		for (const [key, value] of Object.entries(TUNNEL_POD_LABELS)) {
			this.deployment.podMetadata.addLabel(key, value);
		}
		reloadOnChange(this.deployment);

		this.ingress = new CiliumNetworkPolicy(this, "ingress", {
			metadata: {},
			spec: {
				endpointSelector: { matchLabels: TUNNEL_POD_LABELS },
				enableDefaultDeny: { ingress: true },
				ingress: [],
			},
		});

		if (getConfig(this).features.monitoring.enable) {
			this.monitor = new PodMonitor(this, "monitor", {
				metadata: { name: "cloudflared" },
				spec: {
					selector: { matchLabels: TUNNEL_POD_LABELS },
					podMetricsEndpoints: [{ port: "metrics" }],
				},
			});
		}
	}

	/** Lets these pods scrape cloudflared's metrics (`monitor`). */
	allowScrapesFrom(pods: PodSelector) {
		this.ingress.addJsonPatch(
			JsonPatch.add("/spec/ingress/-", {
				fromEndpoints: [{ matchLabels: { "k8s:io.kubernetes.pod.namespace": pods.namespace, ...pods.labels } }],
				toPorts: [
					{
						ports: [
							{
								port: String(METRICS_PORT),
								protocol: CiliumNetworkPolicySpecIngressToPortsPortsProtocol.TCP,
							},
						],
					},
				],
			}),
		);
	}
}
