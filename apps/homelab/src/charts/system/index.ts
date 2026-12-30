import type { ChartProps } from "cdk8s";
import { Construct } from "constructs";
import { ACMEChart } from "./acme";
import { CertManagerChart } from "./cert-manager";
import { CertificateStoreChart } from "./certificate-store";
import { CiliumChart } from "./cilium";
import { CloudflareChart } from "./cloudflare";
import { CloudflareTunnelChart } from "./cloudflare-tunnel";
import { CNPGChart } from "./cnpg";
import { EnvoyGatewayChart } from "./envoy-gateway";
import { ExternalSecretsChart } from "./external-secrets";
import { FluxChart } from "./flux";
import { LANDNSChart } from "./lan-dns";
import { LonghornChart } from "./longhorn";
import { NamespacesChart } from "./namespaces";
import { OpenEBSChart } from "./openebs";
import { PKIChart } from "./pki";
import { PocketIDOperatorChart } from "./pocket-id-operator";
import { PrometheusOperatorChart } from "./prometheus-operator";
import { PublicDNSChart } from "./public-dns";
import { ReloaderChart } from "./reloader";
import { after } from "../../constructs/helm-release";
import { getConfig } from "../../schema/config";
import { isLocal } from "../../utils/environment";
import type { IConstruct } from "constructs";

export interface SystemChartsConstructProps {
	defaultChartProps?: ChartProps;
}

export class SystemChartsConstruct extends Construct {
	namespaces: NamespacesChart;
	flux: FluxChart;
	/** Only with `features.monitoring`. */
	prometheusOperator?: PrometheusOperatorChart;
	cilium: CiliumChart;
	openebs: OpenEBSChart;

	cloudflare: CloudflareChart;
	certManager: CertManagerChart;
	pki: PKIChart;
	acme: ACMEChart;
	certificateStore: CertificateStoreChart;

	envoyGateway: EnvoyGatewayChart;
	lanDNS: LANDNSChart;
	/** With `publicAccess` (the real cluster): the tunnel and the public records. */
	cloudflareTunnel?: CloudflareTunnelChart;
	publicDNS?: PublicDNSChart;

	longhorn?: LonghornChart;
	cnpg: CNPGChart;

	externalSecrets: ExternalSecretsChart;
	reloader: ReloaderChart;

	pocketIdOperator: PocketIDOperatorChart;

	constructor(scope: Construct, id: string, props: SystemChartsConstructProps) {
		super(scope, id);

		this.namespaces = new NamespacesChart(this, "namespaces", props.defaultChartProps ?? {});
		this.flux = new FluxChart(this, "flux", { ...props.defaultChartProps, namespace: "flux-system" });
		// Before everything that adds ServiceMonitors and the like, so their releases can wait for its CRDs.
		if (getConfig(this).features.monitoring.enable) {
			this.prometheusOperator = new PrometheusOperatorChart(this, "prometheus-operator", {
				...props.defaultChartProps,
				namespace: "monitoring",
			});
		}
		this.cilium = new CiliumChart(this, "cilium", {
			...props.defaultChartProps,
			monitoringCRDs: this.prometheusOperator?.crds,
		});
		this.openebs = new OpenEBSChart(this, "openebs", { ...props.defaultChartProps });

		this.cloudflare = new CloudflareChart(this, "cloudflare", { ...props.defaultChartProps });
		this.certManager = new CertManagerChart(this, "cert-manager", {
			...props.defaultChartProps,
			namespace: "cert-manager",
			monitoringCRDs: this.prometheusOperator?.crds,
		});
		this.pki = new PKIChart(this, "pki", { ...props.defaultChartProps, namespace: "cert-manager" });
		this.acme = new ACMEChart(this, "acme", {
			...props.defaultChartProps,
			namespace: "cert-manager",
			pki: this.pki,
			cloudflare: this.cloudflare,
		});
		this.certificateStore = new CertificateStoreChart(this, "certificate-store", {
			...props.defaultChartProps,
			namespace: "cert-manager",
			acme: this.acme,
		});

		this.envoyGateway = new EnvoyGatewayChart(this, "envoy-gateway", {
			...props.defaultChartProps,
			namespace: "envoy-gateway-system",
		});

		this.cilium.addVirtualHostAndRoute(this.envoyGateway.gatewayClass);
		this.cilium.addLoadBalancerPools(this.envoyGateway.gatewayClass);
		this.lanDNS = new LANDNSChart(this, "lan-dns", {
			...props.defaultChartProps,
			monitoringCRDs: this.prometheusOperator?.crds,
		});
		if (getConfig(this).publicAccess.enable) {
			this.cloudflareTunnel = new CloudflareTunnelChart(this, "cloudflare-tunnel", {
				...props.defaultChartProps,
				gatewayClass: this.envoyGateway.gatewayClass,
			});
			this.publicDNS = new PublicDNSChart(this, "public-dns", {
				...props.defaultChartProps,
				cloudflare: this.cloudflare,
				tunnel: this.cloudflareTunnel.tunnel,
				monitoringCRDs: this.prometheusOperator?.crds,
			});
		}

		// Longhorn can't run in Talos-in-Docker; local clusters get a hostpath `replicated` class (openebs.ts).
		if (!isLocal(this)) {
			this.longhorn = new LonghornChart(this, "longhorn", {
				...props.defaultChartProps,
				gatewayClass: this.envoyGateway.gatewayClass,
				monitoringCRDs: this.prometheusOperator?.crds,
			});
		}

		this.cnpg = new CNPGChart(this, "cnpg", {
			...props.defaultChartProps,
			namespace: "cnpg-system",
			certManagerRelease: this.certManager.release,
			monitoringCRDs: this.prometheusOperator?.crds,
		});

		this.externalSecrets = new ExternalSecretsChart(this, "external-secrets", {
			...props.defaultChartProps,
			monitoringCRDs: this.prometheusOperator?.crds,
		});
		this.reloader = new ReloaderChart(this, "reloader", {
			...props.defaultChartProps,
			monitoringCRDs: this.prometheusOperator?.crds,
		});

		this.pocketIdOperator = new PocketIDOperatorChart(this, "pocket-id-operator", {
			...props.defaultChartProps,
			namespace: "pocket-id-operator",
		});
	}

	/**
	 * Makes kapp apply resources validated by a release's webhook only once that release is installed. Call it after
	 * every chart has been created, so resources added by later charts (e.g. certificates) are covered.
	 */
	orderAfterReleases(root: IConstruct) {
		after(this.certManager.release, root, (object) => object.apiGroup.endsWith("cert-manager.io"));
		after(this.cnpg.release, root, (object) => object.apiGroup === "postgresql.cnpg.io");
		after(this.cnpg.barmanCloud, root, (object) => object.apiGroup === "barmancloud.cnpg.io");
		// Helm installs Longhorn's CRDs (its chart has no switch), so its resources also wait for the release.
		if (this.longhorn) {
			after(this.longhorn.release, root, (object) => object.apiGroup === "longhorn.io");
		}
		after(this.externalSecrets.release, root, (object) => object.apiGroup.endsWith("external-secrets.io"));
		if (this.prometheusOperator) {
			after(this.prometheusOperator.crds, root, (object) => object.apiGroup === "monitoring.coreos.com");
		}
	}
}
