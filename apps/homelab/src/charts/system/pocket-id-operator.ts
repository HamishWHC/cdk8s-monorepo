import { Chart, Include } from "cdk8s";
import type { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "1.3.0";
const CRDS_URL = `https://github.com/aclerici38/pocket-id-operator/releases/download/v${VERSION}/crds.yaml`;

/**
 * pocket-id-operator, which runs Pocket ID and keeps its groups, OIDC clients and users in step with their resources
 * (constructs/identity.ts). Pocket ID itself is the core chart charts/core/pocket-id.ts.
 */
export class PocketIDOperatorChart extends Chart {
	crds: Include;
	release: HelmRelease;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.crds = new Include(this, "crds", { url: CRDS_URL });

		this.release = new HelmRelease(this, "default", {
			repository: { oci: "oci://ghcr.io/aclerici38/charts/pocket-id-operator" },
			version: VERSION,
			values: {
				// The instance is our own PocketIDInstance, in the core chart.
				"pocket-id-instance": { instance: { enabled: false } },
				// Pocket ID gets no volume (its files are in Postgres) and our own HTTPRoute.
				workloads: { persistentVolumeClaims: false, httpRoutes: false },
			},
		});
	}
}
