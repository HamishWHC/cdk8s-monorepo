import { Chart } from "cdk8s";
import { Construct } from "constructs";
import { getRootConstruct } from "../charts";
import { getOrCreateCertificate } from "../charts/system/certificate-store";
import type { EnvoyGatewayChart } from "../charts/system/envoy-gateway";
import { DnsEndpoint, DnsEndpointSpecEndpointsRecordType } from "../imports/externaldns.k8s.io";
import {
	Gateway,
	GatewaySpecListenersAllowedRoutesNamespacesFrom,
	GatewaySpecListenersTlsMode,
	HttpRoute,
	HttpRouteSpecRulesFiltersRequestRedirectScheme,
	HttpRouteSpecRulesFiltersRequestRedirectStatusCode,
	HttpRouteSpecRulesFiltersType,
	type GatewaySpecListeners,
	type HttpRouteSpecParentRefs,
} from "../imports/gateway.networking.k8s.io";
import { getConfig } from "../schema/config";
import { LABEL_BASE } from "../utils/common-metadata";
import { PUBLIC_PORT, type EnvoyGatewayClass } from "./envoy-gateway-class";

/**
 * - `lan`: only from the LAN and the VPN (the LAN DNS resolves the hostname to the gateway's LAN address). From
 *   outside, it answers with the "LAN or VPN only" page, if the cluster has public access and `lanOnlyPage` is on.
 * - `public`: from the LAN and the VPN, and from outside through the Cloudflare tunnel.
 */
export type Access = "lan" | "public";

/**
 * What a `VirtualHost` Gateway serves: `lan` (the app, to LAN and VPN clients), `public` (the app, through the tunnel)
 * or `lan-only-page` (the LAN-only page, through the tunnel). The LAN DNS publishes the `lan` Gateways' hostnames.
 */
export const GATEWAY_ACCESS_LABEL = `${LABEL_BASE}/gateway-access`;
export type GatewayAccess = Access | "lan-only-page";

export interface VirtualHostProps {
	hostnames: string[];
	/** @default "lan" */
	access?: Access;
	/**
	 * For `lan` access: whether the hostnames also get a public record to the tunnel, where they answer with the "LAN or
	 * VPN only" page, rather than not resolving outside.
	 * @default the config's `publicAccess.lanOnlyPage`
	 */
	lanOnlyPage?: boolean;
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

function accessLabel(access: GatewayAccess) {
	return { labels: { [GATEWAY_ACCESS_LABEL]: access } };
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
	/**
	 * HTTPS per hostname on the public port, which only the tunnel can reach: the app with `public` access, or the
	 * LAN-only page with `lanOnlyPage`. Only when the cluster has public access (`publicAccess`).
	 */
	public?: Gateway;
	/**
	 * The hostnames' public records, with `public`. Their target is
	 * the tunnel, which the public external-dns fills in.
	 */
	publicRecord?: DnsEndpoint;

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
		const httpsListeners = (
			port: number,
			allowedRoutes?: GatewaySpecListeners["allowedRoutes"],
		): GatewaySpecListeners[] =>
			props.hostnames.map((hostname) => ({
				name: `https-${hostname}`,
				hostname,
				port,
				protocol: "HTTPS",
				tls: {
					mode: GatewaySpecListenersTlsMode.TERMINATE,
					certificateRefs: [getOrCreateCertificate(this, hostname).secretRef],
				},
				allowedRoutes,
			}));

		const lanHttpsListeners = httpsListeners(props.ports?.https ?? 443);
		this.lan = new Gateway(this, "lan", {
			metadata: accessLabel("lan"),
			spec: {
				gatewayClassName: this.gatewayClass.gatewayClass.name,
				listeners: [...httpListeners, ...lanHttpsListeners],
			},
		});

		const { publicAccess } = getConfig(this);
		const lanOnlyPage =
			publicAccess.enable && this.access === "lan" && (props.lanOnlyPage ?? publicAccess.lanOnlyPage);
		let publicHttpsListeners: GatewaySpecListeners[] = [];
		if (publicAccess.enable && this.access === "public") {
			publicHttpsListeners = httpsListeners(PUBLIC_PORT);
			this.public = new Gateway(this, "public", {
				metadata: accessLabel("public"),
				spec: { gatewayClassName: this.gatewayClass.gatewayClass.name, listeners: publicHttpsListeners },
			});
		} else if (lanOnlyPage) {
			// The page's route is in the Envoy Gateway chart, so the listeners let routes from there attach.
			const lanOnly = lanOnlyFallbackOf(this.gatewayClass);
			this.public = new Gateway(this, "public", {
				metadata: accessLabel("lan-only-page"),
				spec: {
					gatewayClassName: this.gatewayClass.gatewayClass.name,
					listeners: httpsListeners(PUBLIC_PORT, {
						namespaces: {
							from: GatewaySpecListenersAllowedRoutesNamespacesFrom.SELECTOR,
							selector: { matchLabels: { "kubernetes.io/metadata.name": lanOnly.namespace } },
						},
					}),
				},
			});
			lanOnly.attach(this.public);
		}

		if (this.public) {
			this.publicRecord = new DnsEndpoint(this, "public-record", {
				metadata: {},
				spec: {
					endpoints: props.hostnames.map((hostname) => ({
						dnsName: hostname,
						// Becomes a CNAME to the tunnel: target-less records get the public external-dns's default target,
						// whose type it infers. Not "CNAME": external-dns 0.24 drops target-less CNAMEs before defaults apply.
						recordType: DnsEndpointSpecEndpointsRecordType.A,
					})),
				},
			});
		}

		const listenerRefs = (gateway: Gateway | undefined, listeners: GatewaySpecListeners[]) =>
			gateway ? listeners.map((listener) => ({ ...ref(gateway), sectionName: listener.name })) : [];
		// The page Gateway isn't the app's: its routes don't attach there.
		const appGateways = [this.lan, ...(this.access === "public" && this.public ? [this.public] : [])];
		this.refs = {
			gateways: appGateways.map(ref),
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

/** The LAN-only page in the gateway class's chart. */
function lanOnlyFallbackOf(gatewayClass: EnvoyGatewayClass) {
	const chart: Partial<EnvoyGatewayChart> = Chart.of(gatewayClass);
	if (chart.lanOnly) return chart.lanOnly;
	throw new Error("The gateway class must be in an EnvoyGatewayChart, which has the LAN-only page.");
}
