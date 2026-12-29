import { type ChartProps } from "cdk8s";
import { Construct } from "constructs";
import { PocketIDChart } from "./pocket-id";

export interface CoreChartsConstructProps {
	defaultChartProps?: ChartProps;
}

export class CoreChartsConstruct extends Construct {
	pocketId: PocketIDChart;

	constructor(scope: Construct, id: string, props: CoreChartsConstructProps) {
		super(scope, id);

		this.pocketId = new PocketIDChart(this, "pocket-id", { ...props.defaultChartProps, namespace: "auth" });
	}
}
