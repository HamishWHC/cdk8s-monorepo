import { Chart, Include } from "cdk8s";
import { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "0.26.1";
// The operator version the chart installs: its release manifest is the only place CloudNativePG publishes its CRDs.
const OPERATOR_VERSION = "1.27.1";
const MANIFEST_URL = `https://github.com/cloudnative-pg/cloudnative-pg/releases/download/v${OPERATOR_VERSION}/cnpg-${OPERATOR_VERSION}.yaml`;

export class CNPGChart extends Chart {
	crds: Include;
	release: HelmRelease;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		// The release manifest installs the whole operator too: keep only its CRDs.
		this.crds = new Include(this, "crds", { url: MANIFEST_URL });
		for (const object of this.crds.apiObjects) {
			if (object.kind !== "CustomResourceDefinition") {
				this.crds.node.tryRemoveChild(object.node.id);
			}
		}

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://cloudnative-pg.github.io/charts" },
			chart: "cloudnative-pg",
			version: VERSION,
			// The chart's CRDs are templates, not Helm's crds/ directory, so turn them off here.
			values: { crds: { create: false } },
		});
	}
}
