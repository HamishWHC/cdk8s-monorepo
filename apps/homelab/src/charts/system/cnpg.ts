import { Chart, Include } from "cdk8s";
import { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import { SharedSecret } from "../../constructs/shared-secret";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "0.30.0";
// The operator version the chart installs: its release manifest is the only place CloudNativePG publishes its CRDs.
const OPERATOR_VERSION = "1.31.0";
const MANIFEST_URL = `https://github.com/cloudnative-pg/cloudnative-pg/releases/download/v${OPERATOR_VERSION}/cnpg-${OPERATOR_VERSION}.yaml`;

const BARMAN_CLOUD_VERSION = "0.9.0";
const BARMAN_CLOUD_PLUGIN_VERSION = "0.16.0";
const BARMAN_CLOUD_MANIFEST_URL = `https://github.com/cloudnative-pg/plugin-barman-cloud/releases/download/v${BARMAN_CLOUD_PLUGIN_VERSION}/manifest.yaml`;

/** The Barman Cloud plugin's name, for a Cluster's `plugins` and a ScheduledBackup's `pluginConfiguration`. */
export const BARMAN_CLOUD_PLUGIN = "barman-cloud.cloudnative-pg.io";

export interface CNPGChartProps extends NamespacedChartProps {
	/** The plugin's TLS certificates come from cert-manager. */
	certManagerRelease: HelmRelease;
	/** prometheus-operator's CRDs: with them (`features.monitoring`), the chart adds its monitors. */
	monitoringCRDs?: HelmRelease;
}

/** CloudNativePG, and its Barman Cloud plugin for backups. See constructs/postgres-cluster.ts. */
export class CNPGChart extends Chart {
	crds: Include;
	release: HelmRelease;
	barmanCloudCRDs: Include;
	barmanCloud: HelmRelease;
	/** The NAS's S3 credentials, from the 1Password item `barman-cloud-s3`, for clusters that back up. */
	backupCredentials: SharedSecret<"accessKeyId" | "secretAccessKey">;

	constructor(scope: Construct, id: string, props: CNPGChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		// The release manifest installs the whole operator too: keep only its CRDs.
		this.crds = crdsOnly(new Include(this, "crds", { url: MANIFEST_URL }));
		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://cloudnative-pg.github.io/charts" },
			chart: "cloudnative-pg",
			version: VERSION,
			dependsOn: props.monitoringCRDs ? [props.monitoringCRDs] : undefined,
			values: {
				// The chart's CRDs are templates, not Helm's crds/ directory, so turn them off here.
				crds: { create: false },
				// The operator's own metrics; each PostgresCluster adds a monitor for its instances.
				monitoring: {
					podMonitorEnabled: props.monitoringCRDs !== undefined,
					grafanaDashboard: {
						create: props.monitoringCRDs !== undefined,
						annotations: { grafana_folder: "cnpg" },
					},
				},
			},
		});

		// The plugin must run in the operator's namespace.
		this.barmanCloudCRDs = crdsOnly(new Include(this, "barman-cloud-crds", { url: BARMAN_CLOUD_MANIFEST_URL }));
		this.barmanCloud = new HelmRelease(this, "barman-cloud", {
			repository: { url: "https://cloudnative-pg.github.io/charts" },
			chart: "plugin-barman-cloud",
			version: BARMAN_CLOUD_VERSION,
			values: { crds: { create: false } },
			dependsOn: [this.release, props.certManagerRelease],
		});

		this.backupCredentials = SharedSecret.onePassword(this, "barman-cloud-s3", {
			keys: ["accessKeyId", "secretAccessKey"],
		});
	}
}

function crdsOnly(include: Include): Include {
	for (const object of include.apiObjects) {
		if (object.kind !== "CustomResourceDefinition") {
			include.node.tryRemoveChild(object.node.id);
		}
	}
	return include;
}
