import { type ApiObject, Chart, Include, JsonPatch } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import { ServiceMonitor } from "../../imports/monitoring.coreos.com";
import { kubePrometheusRules } from "../../utils/kube-prometheus";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "0.96.0";
/** prometheus-operator-crds's version for the operator's `VERSION`. */
const CRDS_CHART_VERSION = "34.0.0";
const BUNDLE_URL = `https://github.com/prometheus-operator/prometheus-operator/releases/download/v${VERSION}/bundle.yaml`;

/**
 * prometheus-operator, which runs Prometheus and Alertmanager and turns `ServiceMonitor`s, `PodMonitor`s and
 * `PrometheusRule`s into their configuration. The Prometheus itself is the core chart charts/core/metrics.ts.
 *
 * The operator has no maintained Helm chart of its own (kube-prometheus-stack absorbed it), so it comes from the
 * release's `bundle.yaml`, as Flux does. Its CRDs come from the project's own `prometheus-operator-crds` chart: they're
 * too big for kapp, which keeps each object's original in an annotation.
 */
export class PrometheusOperatorChart extends Chart {
	crds: HelmRelease;
	install: Include;
	/** The job `prometheus-operator`, as kube-prometheus's alerts for it expect. */
	monitor: ServiceMonitor;
	rules: Include;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.crds = new HelmRelease(this, "crds", {
			repository: { url: "https://prometheus-community.github.io/helm-charts" },
			chart: "prometheus-operator-crds",
			version: CRDS_CHART_VERSION,
		});

		this.install = new Include(this, "install", { url: BUNDLE_URL });
		for (const object of this.install.apiObjects) {
			if (object.kind === "CustomResourceDefinition") {
				this.install.node.tryRemoveChild(object.node.id);
			} else {
				moveToNamespace(object, props.namespace);
			}
		}

		this.monitor = new ServiceMonitor(this, "monitor", {
			metadata: { name: "prometheus-operator" },
			spec: {
				selector: { matchLabels: { "app.kubernetes.io/name": "prometheus-operator" } },
				endpoints: [{ port: "http" }],
			},
		});
		this.rules = kubePrometheusRules(this, "rules", "prometheusOperator");
	}
}

/** The bundle installs into `default`. */
function moveToNamespace(object: ApiObject, namespace: string) {
	switch (object.kind) {
		case "ClusterRole":
			return;
		case "ClusterRoleBinding":
			object.addJsonPatch(JsonPatch.replace("/subjects/0/namespace", namespace));
			return;
		default:
			object.addJsonPatch(JsonPatch.replace("/metadata/namespace", namespace));
	}
}
