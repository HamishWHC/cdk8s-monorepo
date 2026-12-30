import { Construct } from "constructs";
import { getRootConstruct } from "../charts";
import { getOrCreateCertificate } from "../charts/system/certificate-store";
import {
	Gateway,
	GatewaySpecListenersTlsMode,
	HttpRoute,
	HttpRouteSpecRulesFiltersRequestRedirectScheme,
	HttpRouteSpecRulesFiltersRequestRedirectStatusCode,
	HttpRouteSpecRulesFiltersType,
	type GatewaySpecListeners,
	type HttpRouteSpecParentRefs,
} from "../imports/gateway.networking.k8s.io";
import { LABEL_BASE } from "../utils/common-metadata";
import { PUBLIC_PORT, type EnvoyGatewayClass } from "./envoy-gateway-class";

/**
 * - `lan`: only from the LAN and the VPN (UniFi's DNS resolves the hostname to the gateway's LAN address). From
 *   outside, the tunnel's catch-all answers with the "LAN or VPN only" page instead.
 * - `public`: from the LAN and the VPN, and from outside through the Cloudflare tunnel.
 */
export type Access = "lan" | "public";

/**
 * Which clients a Gateway serves, on `VirtualHost`'s Gateways: `lan` or `public`. The LAN DNS publishes the `lan`
 * Gateways' hostnames. Gateways without it (e.g. the LAN-only page's catch-all) get no records.
 */
export const GATEWAY_ACCESS_LABEL = `${LABEL_BASE}/gateway-access`;

export interface VirtualHostProps {
	hostnames: string[];
	/** @default "lan" */
	access?: Access;
	/** @default the Envoy Gateway chart's */
	gatewayClass?: EnvoyGatewayClass;
	/**
	 * Redirects HTTP to HTTPS on the LAN Gateway. The public one has no HTTP: Cloudflare redirects.
	 * @default true
	 */
	redirectHttpToHttps?: boolean;
	/** The LAN Gateway's ports. Others than the defaults also need allowing in the Envoy pods' ingress policy. */
	ports?: {
		http?: number;
		https?: number;
	};
}

function ref(gateway: Gateway) {
	return { name: gateway.name, kind: gateway.kind, group: gateway.apiGroup };
}

/**
 * The Gateways for an app's hostnames. Attach the app's routes to `refs.https`, which spans every Gateway the app's
 * `access` asks for.
 */
export class VirtualHost extends Construct {
	readonly access: Access;
	gatewayClass: EnvoyGatewayClass;
	/** HTTP and HTTPS per hostname, reached through UniFi's DNS. */
	lan: Gateway;
	/** HTTPS per hostname on the public port, which only the tunnel can reach. */
	public?: Gateway;

	refs: Record<"gateways" | "http" | "https", HttpRouteSpecParentRefs[]>;
	httpRedirectorRoute?: HttpRoute;

	constructor(scope: Construct, id: string, props: VirtualHostProps) {
		super(scope, id);
		this.access = props.access ?? "lan";

		const root = getRootConstruct(this);
		this.gatewayClass = props.gatewayClass ?? root.system.envoyGateway.gatewayClass;

		const httpListeners: GatewaySpecListeners[] = props.hostnames.map((hostname) => ({
			name: `http-${hostname}`,
			hostname,
			port: props.ports?.http ?? 80,
			protocol: "HTTP",
		}));
		const httpsListeners = (port: number): GatewaySpecListeners[] =>
			props.hostnames.map((hostname) => ({
				name: `https-${hostname}`,
				hostname,
				port,
				protocol: "HTTPS",
				tls: {
					mode: GatewaySpecListenersTlsMode.TERMINATE,
					certificateRefs: [getOrCreateCertificate(this, hostname).secretRef],
				},
			}));

		const lanHttpsListeners = httpsListeners(props.ports?.https ?? 443);
		this.lan = new Gateway(this, "lan", {
			metadata: { labels: { [GATEWAY_ACCESS_LABEL]: "lan" } },
			spec: {
				gatewayClassName: this.gatewayClass.gatewayClass.name,
				listeners: [...httpListeners, ...lanHttpsListeners],
			},
		});

		const publicHttpsListeners = this.access === "public" ? httpsListeners(PUBLIC_PORT) : [];
		if (this.access === "public") {
			this.public = new Gateway(this, "public", {
				metadata: { labels: { [GATEWAY_ACCESS_LABEL]: "public" } },
				spec: {
					gatewayClassName: this.gatewayClass.gatewayClass.name,
					listeners: publicHttpsListeners,
				},
			});
		}

		const listenerRefs = (gateway: Gateway | undefined, listeners: GatewaySpecListeners[]) =>
			gateway ? listeners.map((listener) => ({ ...ref(gateway), sectionName: listener.name })) : [];
		this.refs = {
			gateways: [this.lan, ...(this.public ? [this.public] : [])].map(ref),
			http: listenerRefs(this.lan, httpListeners),
			https: [...listenerRefs(this.lan, lanHttpsListeners), ...listenerRefs(this.public, publicHttpsListeners)],
		};

		if (props.redirectHttpToHttps ?? true) {
			this.httpRedirectorRoute = new HttpRoute(this, "http-redirector-route", {
				spec: {
					parentRefs: this.refs.http,
					rules: [
						{
							filters: [
								{
									type: HttpRouteSpecRulesFiltersType.REQUEST_REDIRECT,
									requestRedirect: {
										scheme: HttpRouteSpecRulesFiltersRequestRedirectScheme.HTTPS,
										statusCode: HttpRouteSpecRulesFiltersRequestRedirectStatusCode.VALUE_301,
									},
								},
							],
						},
					],
				},
			});
		}
	}
}
