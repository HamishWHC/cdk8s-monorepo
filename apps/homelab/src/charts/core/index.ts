import { type ChartProps } from "cdk8s";
import { Construct } from "constructs";
import { getSystemCharts } from "..";
import { GrafanaChart } from "./grafana";
import { LogsChart } from "./logs";
import { MetricsChart } from "./metrics";
import { PocketIDChart } from "./pocket-id";
import { TracesChart } from "./traces";

export interface CoreChartsConstructProps {
	defaultChartProps?: ChartProps;
}

export class CoreChartsConstruct extends Construct {
	pocketId: PocketIDChart;
	/** Only with `features.monitoring`. */
	metrics?: MetricsChart;
	/** Only with `features.monitoring`. */
	logs?: LogsChart;
	/** Only with `features.monitoring`. */
	traces?: TracesChart;
	/** Only with `features.monitoring`. */
	grafana?: GrafanaChart;

	constructor(scope: Construct, id: string, props: CoreChartsConstructProps) {
		super(scope, id);

		this.pocketId = new PocketIDChart(this, "pocket-id", { ...props.defaultChartProps, namespace: "auth" });

		const monitoringCRDs = getSystemCharts(this).prometheusOperator?.crds;
		if (monitoringCRDs) {
			const monitoring = { ...props.defaultChartProps, namespace: "monitoring" };
			this.metrics = new MetricsChart(this, "metrics", monitoring);
			this.traces = new TracesChart(this, "traces", {
				...monitoring,
				monitoringCRDs,
				prometheusRemoteWriteUrl: this.metrics.prometheus.remoteWriteUrl,
			});
			this.logs = new LogsChart(this, "logs", {
				...monitoring,
				monitoringCRDs,
				tempoOtlpEndpoint: this.traces.tempoOtlpEndpoint,
			});
			this.pocketId.enableTelemetry(this.logs.otlpHttpEndpoint);
			this.grafana = new GrafanaChart(this, "grafana", {
				...monitoring,
				datasources: {
					prometheus: this.metrics.prometheus.url,
					alertmanager: this.metrics.alertmanager.url,
					loki: this.logs.lokiUrl,
					tempo: this.traces.tempoUrl,
				},
				otlpEndpoint: this.logs.otlpGrpcAddress,
				pocketId: this.pocketId,
			});
		}
	}
}
