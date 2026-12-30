import { Chart, Include } from "cdk8s";
import { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import { ClusterSecretStore } from "../../imports/external-secrets.io";
import { getConfig } from "../../schema/config";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "3.0.0";
const CRDS_URL = `https://raw.githubusercontent.com/external-secrets/external-secrets/v${VERSION}/deploy/crds/bundle.yaml`;

/**
 * The 1Password service account's token, the one secret placed by hand (`just bootstrap-secrets`, or `just local`
 * for the local cluster). Nothing synthesised contains it.
 */
export const ONEPASSWORD_TOKEN_SECRET = {
	namespace: "external-secrets",
	name: "onepassword-service-account",
	key: "token",
} as const;

/** The ClusterSecretStore every ExternalSecret and PushSecret uses. */
export const SECRET_STORE_NAME = "onepassword";

/**
 * External Secrets Operator, reading (and, for generated secrets, writing) the 1Password vault named in the config.
 * See docs/secrets.md.
 */
export interface ExternalSecretsChartProps extends Omit<NamespacedChartProps, "namespace"> {
	/** prometheus-operator's CRDs: with them (`features.monitoring`), the chart adds its monitors. */
	monitoringCRDs?: HelmRelease;
}

export class ExternalSecretsChart extends Chart {
	crds: Include;
	release: HelmRelease;
	store: ClusterSecretStore;

	constructor(scope: Construct, id: string, { monitoringCRDs, ...props }: ExternalSecretsChartProps) {
		super(scope, id, { ...props, namespace: ONEPASSWORD_TOKEN_SECRET.namespace });
		addNamespace(this, { name: ONEPASSWORD_TOKEN_SECRET.namespace });

		this.crds = new Include(this, "crds", { url: CRDS_URL });

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://charts.external-secrets.io" },
			chart: "external-secrets",
			version: VERSION,
			dependsOn: monitoringCRDs ? [monitoringCRDs] : undefined,
			values: {
				installCRDs: false,
				serviceMonitor: { enabled: monitoringCRDs !== undefined },
				grafanaDashboard: {
					enabled: monitoringCRDs !== undefined,
					annotations: { grafana_folder: "external-secrets" },
				},
			},
		});

		this.store = new ClusterSecretStore(this, "onepassword", {
			metadata: { name: SECRET_STORE_NAME },
			spec: {
				provider: {
					onepasswordSdk: {
						vault: getConfig(this).secrets.onePassword.vault,
						auth: { serviceAccountSecretRef: ONEPASSWORD_TOKEN_SECRET },
						// Service accounts are rate-limited, so reads are cached; pushes invalidate what they change.
						cache: { ttl: "1h" },
					},
				},
			},
		});
	}
}
