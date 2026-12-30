import { Chart, Include } from "cdk8s";
import type { Construct } from "constructs";
import { getSystemCharts } from "..";
import { Alertmanager } from "../../constructs/alertmanager";
import { ControlPlaneMonitors } from "../../constructs/control-plane-monitors";
import { HelmRelease } from "../../constructs/helm-release";
import { OnePasswordSecret } from "../../constructs/one-password-secret";
import { Prometheus } from "../../constructs/prometheus";
import {
	ServiceMonitor,
	ServiceMonitorSpecEndpointsRelabelingsAction,
	ServiceMonitorSpecEndpointsScheme,
} from "../../imports/monitoring.coreos.com";
import { isLocal } from "../../utils/environment";
import { kubePrometheusDashboards, kubePrometheusRules } from "../../utils/kube-prometheus";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace, labelNamespace } from "../system/namespaces";

const PROMETHEUS_COMMUNITY = "https://prometheus-community.github.io/helm-charts";
const KUBE_STATE_METRICS_VERSION = "9.2.0";
const NODE_EXPORTER_VERSION = "6.0.1";

/**
 * kube-prometheus's rules for Kubernetes, kube-state-metrics and node-exporter, and the general ones such as `Watchdog`
 * and `TargetDown`. They select targets by `job`, which is why the jobs here are named as kube-prometheus names them.
 * Prometheus's, the operator's and Alertmanager's own rules come with their monitors.
 */
const RULES = ["kubePrometheus", "kubernetesControlPlane", "kubeStateMetrics", "nodeExporter"];

/** The kubelet's metrics endpoints: its own, the containers' (cAdvisor), probe results, and resource usage. */
const KUBELET_PATHS = ["/metrics", "/metrics/cadvisor", "/metrics/probes", "/metrics/resource"];

/**
 * The cluster's metrics: Prometheus, and the exporters for what Kubernetes doesn't expose itself (kube-state-metrics
 * for objects, node-exporter for the machines). Only with `features.monitoring`. See docs/observability.md.
 */
export class MetricsChart extends Chart {
	prometheus: Prometheus;
	/** The Discord webhook alerts go to, from 1Password. Not on local clusters, whose vault doesn't have it. */
	discordWebhook?: OnePasswordSecret<"webhookUrl">;
	alertmanager: Alertmanager;
	kubeStateMetrics: HelmRelease;
	nodeExporter: HelmRelease;
	kubelet: ServiceMonitor;
	controlPlane: ControlPlaneMonitors;
	rules: Include[];
	/** kube-prometheus's dashboards for the monitoring stack and the control plane, which dotdc's don't cover. */
	dashboards: Construct;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });
		// node-exporter reads the host's network, processes and filesystems, which Talos's default PodSecurity level
		// (baseline) forbids.
		labelNamespace(this, "pod-security.kubernetes.io/enforce", "privileged");

		const operator = getSystemCharts(this).prometheusOperator;
		if (!operator) {
			throw new Error("MetricsChart needs prometheus-operator, which only exists with `features.monitoring`.");
		}

		if (!isLocal(this)) {
			this.discordWebhook = new OnePasswordSecret(this, "alertmanager-discord", { keys: ["webhookUrl"] });
		}
		this.alertmanager = new Alertmanager(this, "alertmanager", {
			discordWebhookUrl: this.discordWebhook?.keyRef("webhookUrl"),
		});
		this.prometheus = new Prometheus(this, "prometheus", {
			// Tempo writes the metrics it derives from traces (service graphs, span metrics).
			remoteWriteReceiver: true,
			alertmanager: this.alertmanager.serviceRef,
		});

		// Both add ServiceMonitors, so they wait for the CRDs.
		this.kubeStateMetrics = new HelmRelease(this, "kube-state-metrics", {
			repository: { url: PROMETHEUS_COMMUNITY },
			chart: "kube-state-metrics",
			version: KUBE_STATE_METRICS_VERSION,
			dependsOn: [operator.crds],
			values: { prometheus: { monitor: { enabled: true } } },
		});
		this.nodeExporter = new HelmRelease(this, "node-exporter", {
			repository: { url: PROMETHEUS_COMMUNITY },
			chart: "prometheus-node-exporter",
			version: NODE_EXPORTER_VERSION,
			releaseName: "node-exporter",
			dependsOn: [operator.crds],
			values: {
				// The job is the `app.kubernetes.io/name` label: `node-exporter`, as the rules expect.
				nameOverride: "node-exporter",
				prometheus: { monitor: { enabled: true } },
			},
		});

		// The operator keeps the `kubelet` Service's endpoints pointing at every node (`--kubelet-service`).
		this.kubelet = new ServiceMonitor(this, "kubelet", {
			metadata: { name: "kubelet" },
			spec: {
				namespaceSelector: { matchNames: ["kube-system"] },
				selector: { matchLabels: { "app.kubernetes.io/name": "kubelet" } },
				jobLabel: "app.kubernetes.io/name",
				attachMetadata: { node: true },
				endpoints: KUBELET_PATHS.map((path) => ({
					port: "https-metrics",
					path,
					scheme: ServiceMonitorSpecEndpointsScheme.HTTPS,
					bearerTokenFile: "/var/run/secrets/kubernetes.io/serviceaccount/token",
					// Talos's kubelets serve self-signed certificates.
					tlsConfig: { insecureSkipVerify: true },
					// cAdvisor's labels (namespace, pod, container) describe the containers, not the kubelet.
					honorLabels: true,
					interval: "30s",
					relabelings: [
						{
							action: ServiceMonitorSpecEndpointsRelabelingsAction.REPLACE,
							sourceLabels: ["__metrics_path__"],
							targetLabel: "metrics_path",
						},
					],
				})),
			},
		});

		this.controlPlane = new ControlPlaneMonitors(this, "control-plane");

		this.rules = RULES.map((name) => kubePrometheusRules(this, `rules-${name}`, name));
		this.dashboards = kubePrometheusDashboards(
			this,
			"dashboards",
			{
				prometheus: "monitoring",
				"alertmanager-overview": "monitoring",
				"grafana-overview": "monitoring",
				"controller-manager": "kubernetes",
				scheduler: "kubernetes",
			},
			{ "prometheus-k8s": "prometheus" },
		);
	}
}
