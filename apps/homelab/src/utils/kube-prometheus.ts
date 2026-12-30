import { Include, JsonPatch } from "cdk8s";
import type { Construct } from "constructs";

/**
 * kube-prometheus's rendering of the monitoring mixins' alerts and recording rules. They select targets by `job` (and
 * the `monitoring` namespace, which is ours too).
 */
const VERSION = "0.19.0";

/**
 * One of kube-prometheus's `PrometheusRule`s (`manifests/<name>-prometheusRule.yaml`), with the jobs it selects renamed
 * from kube-prometheus's names to ours, e.g. `{ "prometheus-k8s": "prometheus" }`.
 */
export function kubePrometheusRules(
	scope: Construct,
	id: string,
	name: string,
	renameJobs: Record<string, string> = {},
): Include {
	const include = new Include(scope, id, {
		url: `https://raw.githubusercontent.com/prometheus-operator/kube-prometheus/v${VERSION}/manifests/${name}-prometheusRule.yaml`,
	});
	const renames = Object.entries(renameJobs);
	if (renames.length > 0) {
		for (const object of include.apiObjects) {
			let spec = JSON.stringify(object.toJson().spec);
			for (const [from, to] of renames) {
				spec = spec.replaceAll(`job=\\"${from}\\"`, `job=\\"${to}\\"`);
			}
			object.addJsonPatch(JsonPatch.replace("/spec", JSON.parse(spec)));
		}
	}
	return include;
}
