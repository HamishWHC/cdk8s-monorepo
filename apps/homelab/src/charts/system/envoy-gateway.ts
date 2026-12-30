import { Chart, Include } from "cdk8s";
import type { Construct } from "constructs";
import { EnvoyGatewayClass, type OTLPServiceRef } from "../../constructs/envoy-gateway-class";
import { HelmRelease } from "../../constructs/helm-release";
import type { DualAccess } from "../../utils/dual-access";
import type { NamespacedChartProps } from "../../utils/types";
import { addNamespace } from "./namespaces";

const VERSION = "v1.6.0";
const CRDS_URL = `https://github.com/envoyproxy/gateway/releases/download/${VERSION}/envoy-gateway-crds.yaml`;
// The Gateway API version and channel Envoy Gateway's own install manifest bundles.
const GATEWAY_API_VERSION = "v1.4.0";
const GATEWAY_API_CRDS_URL = `https://github.com/kubernetes-sigs/gateway-api/releases/download/${GATEWAY_API_VERSION}/experimental-install.yaml`;

export class EnvoyGatewayChart extends Chart {
	gatewayAPICRDs: Include;
	crds: Include;
	release: HelmRelease;

	classes: DualAccess<EnvoyGatewayClass>;

	constructor(scope: Construct, id: string, props: NamespacedChartProps) {
		super(scope, id, props);
		addNamespace(this, { name: props.namespace });

		this.gatewayAPICRDs = new Include(this, "gateway-api-crds", { url: GATEWAY_API_CRDS_URL });
		this.crds = new Include(this, "crds", { url: CRDS_URL });

		this.release = new HelmRelease(this, "default", {
			repository: { oci: "oci://docker.io/envoyproxy/gateway-helm" },
			version: VERSION,
			releaseName: "envoy-gateway",
		});

		this.classes = {
			internal: new EnvoyGatewayClass(this, "internal-gateway-class", { mode: "internal" }),
			external: new EnvoyGatewayClass(this, "external-gateway-class", { mode: "external" }),
		};
	}

	/** Traces every request through both gateway classes (see `EnvoyGatewayClass.traceTo`). */
	traceTo(endpoint: OTLPServiceRef) {
		this.classes.external.traceTo(endpoint);
		this.classes.internal.traceTo(endpoint);
	}
}
