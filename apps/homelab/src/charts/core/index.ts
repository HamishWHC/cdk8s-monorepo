import { type ChartProps } from "cdk8s";
import { Construct } from "constructs";
import { getSystemCharts } from "..";
import { GrafanaChart } from "./grafana";
import { LogsChart } from "./logs";
import { MetricsChart } from "./metrics";
import { PocketIDChart } from "./pocket-id";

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
	grafana?: GrafanaChart;

	constructor(scope: Construct, id: string, props: CoreChartsConstructProps) {
		super(scope, id);

		this.pocketId = new PocketIDChart(this, "pocket-id", { ...props.defaultChartProps, namespace: "auth" });

		const monitoringCRDs = getSystemCharts(this).prometheusOperator?.crds;
		if (monitoringCRDs) {
			const monitoring = { ...props.defaultChartProps, namespace: "monitoring" };
			this.metrics = new MetricsChart(this, "metrics", monitoring);
			this.logs = new LogsChart(this, "logs", { ...monitoring, monitoringCRDs });
			this.grafana = new GrafanaChart(this, "grafana", {
				...monitoring,
				datasources: { prometheus: this.metrics.prometheus.url, loki: this.logs.lokiUrl },
				pocketId: this.pocketId,
			});
		}
	}
}
