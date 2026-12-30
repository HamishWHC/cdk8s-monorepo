import { Construct } from "constructs";
import { getOrCreateCertificate } from "../charts/system/certificate-store";
import { HttpRouteFilter } from "../imports/gateway.envoyproxy.io";
import {
	Gateway,
	GatewaySpecListenersTlsMode,
	HttpRoute,
	HttpRouteSpecRulesFiltersType,
} from "../imports/gateway.networking.k8s.io";
import { KubeConfigMap } from "../imports/k8s";
import { PUBLIC_PORT, type EnvoyGatewayClass } from "./envoy-gateway-class";

export interface LANOnlyFallbackProps {
	/** Every hostname under it that has no public Gateway gets the page. */
	domain: string;
	gatewayClass: EnvoyGatewayClass;
}

/**
 * The public catch-all: a `*.<domain>` listener on the public port, answering with the "only available on the LAN or
 * via VPN" page. The tunnel sends every hostname here; apps with a public Gateway win, because Envoy prefers exact
 * hostnames to wildcards.
 */
export class LANOnlyFallback extends Construct {
	gateway: Gateway;
	body: KubeConfigMap;
	page: HttpRouteFilter;
	route: HttpRoute;

	constructor(scope: Construct, id: string, props: LANOnlyFallbackProps) {
		super(scope, id);

		const hostname = `*.${props.domain}`;
		const listener = "https-catch-all";
		this.gateway = new Gateway(this, "gateway", {
			spec: {
				gatewayClassName: props.gatewayClass.gatewayClass.name,
				listeners: [
					{
						name: listener,
						hostname,
						port: PUBLIC_PORT,
						protocol: "HTTPS",
						tls: {
							mode: GatewaySpecListenersTlsMode.TERMINATE,
							certificateRefs: [getOrCreateCertificate(this, hostname).secretRef],
						},
					},
				],
			},
		});

		this.body = new KubeConfigMap(this, "body", { data: { "response.body": PAGE } });
		this.page = new HttpRouteFilter(this, "page", {
			spec: {
				directResponse: {
					statusCode: 403,
					contentType: "text/html; charset=utf-8",
					body: { type: "ValueRef", valueRef: { group: "", kind: "ConfigMap", name: this.body.name } },
				},
			},
		});

		this.route = new HttpRoute(this, "route", {
			spec: {
				parentRefs: [
					{
						name: this.gateway.name,
						kind: this.gateway.kind,
						group: this.gateway.apiGroup,
						sectionName: listener,
					},
				],
				rules: [
					{
						filters: [
							{
								type: HttpRouteSpecRulesFiltersType.EXTENSION_REF,
								extensionRef: {
									group: this.page.apiGroup,
									kind: this.page.kind,
									name: this.page.name,
								},
							},
						],
					},
				],
			},
		});
	}
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>LAN or VPN only</title>
<style>
	:root { color-scheme: light dark; }
	body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 1.1rem/1.5 system-ui, sans-serif; }
	main { max-width: 32rem; padding: 2rem; text-align: center; }
	h1 { font-size: 1.5rem; margin: 0 0 0.5rem; }
	p { margin: 0; opacity: 0.75; }
</style>
</head>
<body>
<main>
	<h1>Not available from here</h1>
	<p>This application is only available on the LAN or via VPN.</p>
</main>
</body>
</html>
`;
