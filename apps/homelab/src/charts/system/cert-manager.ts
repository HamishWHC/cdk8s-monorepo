import { Chart, Include } from "cdk8s";
import { Construct } from "constructs";
import { HelmRelease } from "../../constructs/helm-release";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "v1.17.2";
const CRDS_URL = `https://github.com/cert-manager/cert-manager/releases/download/${VERSION}/cert-manager.crds.yaml`;

export class CertManagerChart extends Chart {
	CRDs: Include;
	release: HelmRelease;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.CRDs = new Include(this, "crds", {
			url: CRDS_URL,
		});

		this.release = new HelmRelease(this, "default", {
			repository: { url: "https://charts.jetstack.io" },
			chart: "cert-manager",
			version: VERSION,
			values: {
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
