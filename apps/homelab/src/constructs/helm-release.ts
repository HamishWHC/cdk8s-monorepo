import { ApiObject, Chart } from "cdk8s";
import { Construct, type IConstruct } from "constructs";
import { getOrCreateHelmRepository } from "../charts/system/flux";
import {
	HelmRelease as FluxHelmRelease,
	type HelmReleaseSpec,
	HelmReleaseSpecChartRefKind,
	HelmReleaseSpecChartSpecSourceRefKind,
	HelmReleaseSpecInstallCrds,
	HelmReleaseSpecUpgradeCrds,
} from "../imports/helm.toolkit.fluxcd.io";
import { OciRepository, OciRepositorySpecLayerSelectorOperation } from "../imports/source.toolkit.fluxcd.io";

export type HelmChartRepository =
	/** A classic chart repository (`index.yaml`), shared by every release from it. */
	| { url: string }
	/** An OCI chart, e.g. `oci://docker.io/envoyproxy/gateway-helm`. */
	| { oci: string };

export interface HelmReleaseProps {
	repository: HelmChartRepository;
	/** The chart's name in a classic repository. Ignored for OCI charts, whose URL names the chart. */
	chart?: string;
	version: string;
	/** @default the chart's name, or the OCI URL's last path segment */
	releaseName?: string;
	/** @default the enclosing chart's namespace */
	namespace?: string;
	values?: Record<string, unknown>;
	/** Releases Flux must install first. */
	dependsOn?: HelmRelease[];
	/**
	 * Whether Helm installs the chart's CRDs. By default it doesn't: charts include their CRDs as manifests, which kapp
	 * applies before anything that uses them.
	 *
	 * @default false
	 */
	installCRDs?: boolean;
	/** @default "10m" */
	timeout?: string;
}

/**
 * A Helm chart installed by Flux's helm-controller (see charts/system/flux.ts).
 *
 * The release is a kapp change group: use `after` to apply resources only once it's installed, e.g. resources a
 * chart's webhook validates.
 */
export class HelmRelease extends Construct {
	release: FluxHelmRelease;
	/** The OCI chart's source. Classic repositories are shared, in the Flux chart. */
	source?: OciRepository;
	changeGroup: string;

	constructor(scope: Construct, id: string, props: HelmReleaseProps) {
		super(scope, id);

		const namespace = props.namespace ?? Chart.of(this).namespace;
		const chart = "oci" in props.repository ? props.repository.oci.split("/").at(-1) : props.chart;
		if (!chart) {
			throw new Error("`chart` is required for charts from a classic repository");
		}
		const name = props.releaseName ?? chart;
		this.changeGroup = `homelab.hamishwhc.com/helm-release-${namespace ?? "default"}-${name}`;

		let chartSource: Pick<HelmReleaseSpec, "chart" | "chartRef">;
		if ("oci" in props.repository) {
			this.source = new OciRepository(this, "source", {
				metadata: { name, namespace },
				spec: {
					url: props.repository.oci,
					ref: { tag: props.version },
					interval: "1h",
					layerSelector: {
						mediaType: "application/vnd.cncf.helm.chart.content.v1.tar+gzip",
						operation: OciRepositorySpecLayerSelectorOperation.COPY,
					},
				},
			});
			chartSource = { chartRef: { kind: HelmReleaseSpecChartRefKind.OCI_REPOSITORY, name } };
		} else {
			const repository = getOrCreateHelmRepository(this, props.repository.url);
			chartSource = {
				chart: {
					spec: {
						chart,
						version: props.version,
						interval: "1h",
						sourceRef: {
							kind: HelmReleaseSpecChartSpecSourceRefKind.HELM_REPOSITORY,
							name: repository.name,
							namespace: repository.metadata.namespace,
						},
					},
				},
			};
		}

		const crds = props.installCRDs ?? false;
		this.release = new FluxHelmRelease(this, "default", {
			metadata: {
				name,
				namespace,
				annotations: { "kapp.k14s.io/change-group": this.changeGroup },
			},
			spec: {
				...chartSource,
				releaseName: name,
				interval: "1h",
				timeout: props.timeout ?? "10m",
				install: {
					crds: crds ? HelmReleaseSpecInstallCrds.CREATE_REPLACE : HelmReleaseSpecInstallCrds.SKIP,
					remediation: { retries: 3 },
				},
				upgrade: {
					crds: crds ? HelmReleaseSpecUpgradeCrds.CREATE_REPLACE : HelmReleaseSpecUpgradeCrds.SKIP,
					remediation: { retries: 3 },
				},
				values: props.values,
				dependsOn: props.dependsOn?.map(({ release }) => ({
					name: release.name,
					namespace: release.metadata.namespace,
				})),
			},
		});
	}
}

/**
 * Makes kapp apply every API object under `scope` (optionally only those matching `filter`) after `release` is
 * installed. Call it once the objects exist: objects added under `scope` later aren't covered.
 */
export function after(release: HelmRelease, scope: IConstruct, filter: (object: ApiObject) => boolean = () => true) {
	const key = `kapp.k14s.io/change-rule.${release.release.name}`;
	for (const object of scope.node.findAll()) {
		if (object instanceof ApiObject && object !== release.release && filter(object)) {
			object.metadata.addAnnotation(key, `upsert after upserting ${release.changeGroup}`);
		}
	}
}
