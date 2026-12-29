import { type ChartProps } from "cdk8s";
import { Construct } from "constructs";

export interface CoreChartsConstructProps {
	defaultChartProps?: ChartProps;
}

export class CoreChartsConstruct extends Construct {
	constructor(scope: Construct, id: string, _props: CoreChartsConstructProps) {
		super(scope, id);
	}
}
