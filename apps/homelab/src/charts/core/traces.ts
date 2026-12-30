import { Chart } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "../system/namespaces";

const VERSION = "3.2.2";
const HTTP_PORT = 3200;
const OTLP_GRPC_PORT = 4317;

export interface TracesChartProps extends NamespacedChartProps {
	/** prometheus-operator's CRDs, for the chart's ServiceMonitor. */
	monitoringCRDs: HelmRelease;
	/** Where Tempo's metrics generator writes service graphs and span metrics. */
	prometheusRemoteWriteUrl: string;
	/** @default "168h" (7 days) */
	retention?: string;
}

/**
 * Traces: Tempo, as a single binary on a Longhorn volume. Nothing sends to it directly: apps send OTLP to Alloy (the
 * logs chart), which adds Kubernetes metadata and forwards here. Only with `features.monitoring`. See
 * docs/observability.md.
 */
export class TracesChart extends Chart {
	/** For Grafana. */
	readonly tempoUrl: string;
	/** Where Alloy forwards traces (OTLP over gRPC, plaintext). */
	readonly tempoOtlpEndpoint: string;
	tempo: HelmRelease;

	constructor(scope: Construct, id: string, props: TracesChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });
		this.tempoUrl = `http://tempo.${props.namespace}.svc:${HTTP_PORT}`;
		this.tempoOtlpEndpoint = `tempo.${props.namespace}.svc:${OTLP_GRPC_PORT}`;

		this.tempo = new HelmRelease(this, "tempo", {
			repository: { url: "https://grafana-community.github.io/helm-charts" },
			chart: "tempo",
			version: VERSION,
			dependsOn: [props.monitoringCRDs],
			values: {
				tempo: {
					reportingEnabled: false,
					retention: props.retention ?? "168h",
					metricsGenerator: {
						enabled: true,
						remoteWriteUrl: props.prometheusRemoteWriteUrl,
						storage: { path: "/var/tempo/metrics" },
					},
					overrides: { defaults: { metrics_generator: { processors: ["service-graphs", "span-metrics"] } } },
				},
				// Until the NAS's S3 exists (see the TODO), blocks stay on this volume.
				persistence: { enabled: true, storageClassName: "replicated", size: "20Gi" },
				serviceMonitor: { enabled: true },
			},
		});
	}
}
