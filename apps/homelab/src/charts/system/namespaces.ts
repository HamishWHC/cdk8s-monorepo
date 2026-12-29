import { createContext } from "cdk-typed-context";
import { Chart, type ApiObjectMetadata, type ChartProps } from "cdk8s";
import { Namespace } from "cdk8s-plus-37";
import type { Construct } from "constructs";

export interface NamespacesChartContextOptions {
	defaultNamespaceName?: string;
}

export const NamespacesChartContext = createContext<{ chart: NamespacesChart | null } & NamespacesChartContextOptions>(
	"Namespaces",
	{
		errorOnMissing: "`NamespacesChart` has not been setup for this construct tree.",
	},
);

export function setupNamespacesChartContext(scope: Construct, options: NamespacesChartContextOptions) {
	NamespacesChartContext.set(scope, { chart: null, ...options });
}

export function addNamespace(scope: Construct, metadata: ApiObjectMetadata) {
	const ctx = NamespacesChartContext.get(scope);
	if (!ctx.chart) {
		throw new Error("`NamespacesChart` has not been setup for this construct tree.");
	}
	return ctx.chart.addNamespace(scope, metadata);
}

/**
 * Adds a label to the namespace `scope`'s chart deploys into. It must be one `NamespacesChart` manages (added with
 * `addNamespace`), so not `default`.
 */
export function labelNamespace(scope: Construct, key: string, value: string) {
	const ctx = NamespacesChartContext.get(scope);
	if (!ctx.chart) {
		throw new Error("`NamespacesChart` has not been setup for this construct tree.");
	}
	const name = namespaceOf(scope);
	const namespace = ctx.chart.namespaces[name];
	if (!namespace) {
		throw new Error(
			`Namespace ${name} isn't managed by NamespacesChart (add it with \`addNamespace\`), so it can't be labelled.`,
		);
	}
	namespace.metadata.addLabel(key, value);
}

export function getDefaultNamespaceName(scope: Construct) {
	const ctx = NamespacesChartContext.get(scope);
	return ctx.defaultNamespaceName;
}

/** The namespace a construct's resources land in: its chart's, or the default one, as `addNamespace` does. */
export function namespaceOf(scope: Construct): string {
	return Chart.of(scope).namespace ?? getDefaultNamespaceName(scope) ?? "default";
}

export class NamespacesChart extends Chart {
	namespaces: Record<string, Namespace> = {};

	constructor(scope: Construct, id: string, props: ChartProps) {
		super(scope, id, props);

		const ctx = NamespacesChartContext.get(scope);
		if (ctx.chart) {
			throw new Error("`NamespacesChart` has already been setup for this construct tree.");
		}

		ctx.chart = this;
	}

	addNamespace(scope: Construct, metadata: ApiObjectMetadata) {
		const ctx = NamespacesChartContext.get(scope);
		const name = metadata.name ?? ctx.defaultNamespaceName ?? "default";

		if (!(name in this.namespaces) && name !== "default") {
			let chart: Chart | null;
			try {
				chart = Chart.of(scope);
			} catch {
				chart = null;
			}

			this.namespaces[name] = new Namespace(this, name, {
				metadata: {
					...metadata,
					labels: {
						...chart?.labels,
						...metadata.labels,
					},
				},
			});
		}
	}
}
