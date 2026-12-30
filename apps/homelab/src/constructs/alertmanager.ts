import type { Include } from "cdk8s";
import { Construct } from "constructs";
import {
	Alertmanager as AlertmanagerResource,
	AlertmanagerConfig,
	AlertmanagerConfigSpecRouteMatchersMatchType,
	type AlertmanagerConfigSpecReceivers,
	AlertmanagerSpecStorageVolumeClaimTemplateSpecResourcesRequests,
	type PodMonitor,
} from "../imports/monitoring.coreos.com";
import { namespaceOf } from "../charts/system/namespaces";
import { kubePrometheusRules } from "../utils/kube-prometheus";
import type { StorageClassName } from "../utils/storage-class-names";
import { selfMonitor } from "./prometheus";

export interface AlertmanagerProps {
	/** A Discord webhook URL, in a Secret. Without one, alerts go nowhere (e.g. local clusters). */
	discordWebhookUrl?: { name: string; key: string };
}

/**
 * An Alertmanager run by prometheus-operator, sending every alert to Discord. Its routing is the `AlertmanagerConfig`
 * here, applied globally rather than only to alerts from its own namespace.
 */
export class Alertmanager extends Construct {
	/** For Prometheus's `alerting`. The operator creates the `alertmanager-operated` Service. */
	readonly serviceRef: { name: string; namespace: string; port: string };
	/** For Grafana. */
	readonly url: string;
	config: AlertmanagerConfig;
	alertmanager: AlertmanagerResource;
	/** Scraped as the job `alertmanager`, with kube-prometheus's alerts for it. */
	monitor: PodMonitor;
	rules: Include;

	constructor(scope: Construct, id: string, props: AlertmanagerProps = {}) {
		super(scope, id);

		const name = "alertmanager";
		const namespace = namespaceOf(this);
		this.serviceRef = { name: "alertmanager-operated", namespace, port: "web" };
		this.url = `http://alertmanager-operated.${namespace}.svc:9093`;

		const receivers: AlertmanagerConfigSpecReceivers[] = [{ name: "none" }];
		if (props.discordWebhookUrl) {
			receivers.push({
				name: "discord",
				discordConfigs: [{ apiUrl: props.discordWebhookUrl, sendResolved: true }],
			});
		}
		this.config = new AlertmanagerConfig(this, "config", {
			metadata: { name },
			spec: {
				route: {
					receiver: props.discordWebhookUrl ? "discord" : "none",
					groupBy: ["namespace", "alertname"],
					groupWait: "30s",
					groupInterval: "5m",
					repeatInterval: "12h",
					routes: [
						// `Watchdog` always fires, to show alerting works; `InfoInhibitor` only silences info alerts.
						{
							receiver: "none",
							matchers: [
								{
									name: "alertname",
									value: "Watchdog|InfoInhibitor",
									matchType: AlertmanagerConfigSpecRouteMatchersMatchType.VALUE_EQUAL_TILDE,
								},
							],
						},
					],
				},
				receivers,
				// Info alerts are muted while something in the same namespace is warning or worse (kube-prometheus's rule).
				inhibitRules: [
					{
						sourceMatch: [{ name: "alertname", value: "InfoInhibitor" }],
						targetMatch: [{ name: "severity", value: "info" }],
						equal: ["namespace"],
					},
				],
			},
		});

		this.alertmanager = new AlertmanagerResource(this, "default", {
			metadata: { name },
			spec: {
				replicas: 1,
				alertmanagerConfiguration: { name: this.config.name },
				// Silences and what's been sent survive restarts.
				storage: {
					volumeClaimTemplate: {
						spec: {
							storageClassName: "replicated" satisfies StorageClassName,
							accessModes: ["ReadWriteOnce"],
							resources: {
								requests: {
									storage:
										AlertmanagerSpecStorageVolumeClaimTemplateSpecResourcesRequests.fromString(
											"1Gi",
										),
								},
							},
						},
					},
				},
				securityContext: { runAsNonRoot: true, runAsUser: 65534, runAsGroup: 65534, fsGroup: 65534 },
			},
		});

		this.monitor = selfMonitor(this, "alertmanager", name);
		this.rules = kubePrometheusRules(this, "rules", "alertmanager", { "alertmanager-main": "alertmanager" });
	}
}
