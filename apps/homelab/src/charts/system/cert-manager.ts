import { Chart, Include } from "cdk8s";
import { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "v1.17.2";
const CRDS_URL = `https://github.com/cert-manager/cert-manager/releases/download/${VERSION}/cert-manager.crds.yaml`;

export interface CertManagerChartProps extends NamespacedChartProps {
	/** prometheus-operator's CRDs: with them (`features.monitoring`), the chart adds its monitors. */
	monitoringCRDs?: HelmRelease;
}

export class CertManagerChart extends Chart {
	CRDs: Include;
	release: HelmRelease;

	constructor(scope: Construct, id: string, { monitoringCRDs, ...props }: CertManagerChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.CRDs = new Include(this, "crds", {
			url: CRDS_URL,
		});

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://charts.jetstack.io" },
			chart: "cert-manager",
			version: VERSION,
			dependsOn: monitoringCRDs ? [monitoringCRDs] : undefined,
			values: {
				prometheus: { servicemonitor: { enabled: monitoringCRDs !== undefined } },
				extraArgs: [
					`--cluster-resource-namespace=${props.namespace}`,
					"--feature-gates=AdditionalCertificateOutputFormats=true",
					"--enable-certificate-owner-ref",
				],
				webhook: {
					extraArgs: ["--feature-gates=AdditionalCertificateOutputFormats=true"],
				},
			},
		});
	}
}
