import { ApiObject, Chart, type ChartProps } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import { addNamespace } from "./namespaces";

const VERSION = "2.2.21";

/** The pod template annotation Reloader sets to restart a workload (its `annotations` reload strategy). */
const RELOADED_ANNOTATION = "reloader.stakater.com/last-reloaded-from";

export interface ReloaderChartProps extends Omit<ChartProps, "namespace"> {
	/** prometheus-operator's CRDs: with them (`features.monitoring`), the chart adds its monitors. */
	monitoringCRDs?: HelmRelease;
}

/** Restarts workloads when a Secret or ConfigMap they use changes. Opt workloads in with `reloadOnChange`. */
export class ReloaderChart extends Chart {
	release: HelmRelease;
	kappConfig: ApiObject;

	constructor(scope: Construct, id: string, { monitoringCRDs, ...props_ }: ReloaderChartProps) {
		const props = { ...props_, namespace: "reloader" };
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://stakater.github.io/stakater-charts" },
			chart: "reloader",
			version: VERSION,
			dependsOn: monitoringCRDs ? [monitoringCRDs] : undefined,
			values: {
				reloader: {
					podMonitor: { enabled: monitoringCRDs !== undefined },
					// Restart by annotating the pod template, rather than adding an env var to every container.
					reloadStrategy: "annotations",
				},
			},
		});

		// kapp would otherwise remove Reloader's annotation on the next deploy, restarting the workload again.
		this.kappConfig = new ApiObject(this, "kapp-config", {
			apiVersion: "kapp.k14s.io/v1alpha1",
			kind: "Config",
			rebaseRules: [
				{
					path: ["spec", "template", "metadata", "annotations", RELOADED_ANNOTATION],
					type: "copy",
					sources: ["existing"],
					resourceMatchers: ["Deployment", "StatefulSet", "DaemonSet"].map((kind) => ({
						apiVersionKindMatcher: { apiVersion: "apps/v1", kind },
					})),
				},
			],
		});
	}
}

/** Makes Reloader restart a workload (e.g. a Deployment) when a Secret or ConfigMap it uses changes. */
export function reloadOnChange(workload: { metadata: { addAnnotation(key: string, value: string): void } }) {
	workload.metadata.addAnnotation("reloader.stakater.com/auto", "true");
}
