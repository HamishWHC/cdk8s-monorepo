import { type ApiObject, Include, JsonPatch } from "cdk8s";
import { Construct } from "constructs";
import { KubeConfigMap } from "../imports/k8s";

/**
 * kube-prometheus's rendering of the monitoring mixins' alerts, recording rules and dashboards. They select targets by
 * `job` (and the `monitoring` namespace, which is ours too).
 */
const VERSION = "0.19.0";
const MANIFESTS = `https://raw.githubusercontent.com/prometheus-operator/kube-prometheus/v${VERSION}/manifests`;

/** Jobs to rename from kube-prometheus's names to ours, e.g. `{ "prometheus-k8s": "prometheus" }`. */
export type JobRenames = Record<string, string>;

/** One of kube-prometheus's `PrometheusRule`s (`manifests/<name>-prometheusRule.yaml`). */
export function kubePrometheusRules(scope: Construct, id: string, name: string, renameJobs: JobRenames = {}): Include {
	const include = new Include(scope, id, { url: `${MANIFESTS}/${name}-prometheusRule.yaml` });
	for (const object of include.apiObjects) {
		renameJobsIn(object, "/spec", renameJobs);
	}
	return include;
}

/**
 * Some of kube-prometheus's dashboards, as ConfigMaps for Grafana's sidecar: `dashboards` maps each one's name (e.g.
 * `prometheus`, from the ConfigMap `grafana-dashboard-prometheus`) to its Grafana folder.
 */
export function kubePrometheusDashboards(
	scope: Construct,
	id: string,
	dashboards: Record<string, string>,
	renameJobs: JobRenames = {},
): Construct {
	const construct = new Construct(scope, id);
	// The file is one ConfigMapList, of every dashboard.
	const include = new Include(construct, "all", { url: `${MANIFESTS}/grafana-dashboardDefinitions.yaml` });
	const items: { metadata: { name: string }; data: Record<string, string> }[] = include.apiObjects.flatMap(
		(list) => list.toJson().items,
	);
	construct.node.tryRemoveChild(include.node.id);

	for (const [name, folder] of Object.entries(dashboards)) {
		const item = items.find((candidate) => candidate.metadata.name === `grafana-dashboard-${name}`);
		if (!item) {
			throw new Error(`kube-prometheus ${VERSION} has no dashboard ${name}`);
		}
		const configMap = new KubeConfigMap(construct, name, {
			metadata: {
				name: item.metadata.name,
				labels: { grafana_dashboard: "1" },
				annotations: { grafana_folder: folder },
			},
			data: item.data,
		});
		renameJobsIn(configMap, "/data", renameJobs);
	}
	return construct;
}

/** Renames jobs in the selectors (`job="…"`) of every string at `path`, a PromQL query or a dashboard's JSON. */
function renameJobsIn(object: ApiObject, path: string, renameJobs: JobRenames) {
	const renames = Object.entries(renameJobs);
	if (renames.length === 0) {
		return;
	}
	const rename = (value: unknown): unknown => {
		if (typeof value === "string") {
			// Dashboards' queries are JSON inside a string, so their quotes are escaped.
			return renames.reduce(
				(text, [from, to]) => text.replaceAll(new RegExp(`job=(\\\\?)"${from}\\1"`, "g"), `job=$1"${to}$1"`),
				value,
			);
		}
		if (Array.isArray(value)) {
			return value.map(rename);
		}
		if (value && typeof value === "object") {
			return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, rename(inner)]));
		}
		return value;
	};
	const json = object.toJson();
	const current = path
		.split("/")
		.slice(1)
		.reduce((value, key) => value[key], json);
	object.addJsonPatch(JsonPatch.replace(path, rename(current)));
}
