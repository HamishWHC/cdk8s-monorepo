import { Lazy } from "cdk8s";
import { Construct } from "constructs";
import { HttpRouteFilter } from "../imports/gateway.envoyproxy.io";
import {
	type Gateway,
	HttpRoute,
	type HttpRouteSpecParentRefs,
	HttpRouteSpecRulesFiltersType,
} from "../imports/gateway.networking.k8s.io";
import { KubeConfigMap } from "../imports/k8s";
import { namespaceOf } from "../charts/system/namespaces";

/** Gateway API's limit on a route's parents. */
const MAX_PARENTS = 32;

/**
 * The "only available on the LAN or via VPN" page, for LAN-only apps' public hostnames (`VirtualHost`'s
 * `lanOnlyPage`). Rendered once: each such app's `public` Gateway is attached to the page's route, which lives here,
 * next to the filter it uses (a route can only use filters from its own namespace).
 */
export class LANOnlyFallback extends Construct {
	body: KubeConfigMap;
	page: HttpRouteFilter;
	/** The page's routes: a new one every 32 attached Gateways. */
	routes: HttpRoute[] = [];
	private parents: HttpRouteSpecParentRefs[][] = [];

	constructor(scope: Construct, id: string) {
		super(scope, id);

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
	}

	/** The namespace routes attaching to a page Gateway come from: its listeners must allow it. */
	get namespace(): string {
		return namespaceOf(this);
	}

	/**
	 * Serves the page on every listener of `gateway`, which must allow routes from `namespace`. The whole Gateway is
	 * the parent, so it should only have page listeners.
	 */
	attach(gateway: Gateway) {
		let parents = this.parents.at(-1);
		if (!parents || parents.length >= MAX_PARENTS) {
			parents = [];
			this.parents.push(parents);
			this.routes.push(this.createRoute(this.routes.length, parents));
		}
		parents.push({
			name: gateway.name,
			namespace: namespaceOf(gateway),
			kind: gateway.kind,
			group: gateway.apiGroup,
		});
	}

	private createRoute(index: number, parents: HttpRouteSpecParentRefs[]) {
		return new HttpRoute(this, index === 0 ? "route" : `route-${index + 1}`, {
			spec: {
				// Filled as Gateways are attached, so resolved at synthesis.
				parentRefs: Lazy.any({ produce: () => parents }),
				// No hostnames: every hostname of the attached listeners.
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
