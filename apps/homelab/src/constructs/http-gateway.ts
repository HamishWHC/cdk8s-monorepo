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
import type { EnvoyGatewayClass } from "./envoy-gateway-class";

export interface HTTPGatewayProps {
	hostnames: string[];
	/** @default the Envoy Gateway chart's */
	gatewayClass?: EnvoyGatewayClass;
	/**
	 * @default true
	 */
	redirectHttpToHttps?: boolean;
	ports?: {
		http?: number;
		https?: number;
	};
}

export class HTTPGateway extends Construct {
	gateway: Gateway;
	gatewayClass: EnvoyGatewayClass;

	refs: Record<"gateways" | "http" | "https", HttpRouteSpecParentRefs[]>;
	httpRedirectorRoute?: HttpRoute;

	constructor(scope: Construct, id: string, props: HTTPGatewayProps) {
		super(scope, id);

		const httpListeners: GatewaySpecListeners[] = props.hostnames.map((hostname) => ({
			name: `http-${hostname}`,
			hostname,
			port: props.ports?.http ?? 80,
			protocol: "HTTP",
		}));
		const httpsListeners: GatewaySpecListeners[] = props.hostnames.map((hostname) => {
			const entry = getOrCreateCertificate(this, hostname);
			return {
				name: `https-${hostname}`,
				hostname,
				port: props.ports?.https ?? 443,
				protocol: "HTTPS",
				tls: {
					mode: GatewaySpecListenersTlsMode.TERMINATE,
					certificateRefs: [entry.secretRef],
				},
			};
		});

		const root = getRootConstruct(this);
		this.gatewayClass = props.gatewayClass ?? root.system.envoyGateway.gatewayClass;

		this.gateway = new Gateway(this, "default", {
			spec: {
				gatewayClassName: this.gatewayClass.gatewayClass.name,
				listeners: [...httpListeners, ...httpsListeners],
			},
		});

		const gatewayRefs = [{ name: this.gateway.name, kind: this.gateway.kind, group: this.gateway.apiGroup }];
		this.refs = {
			gateways: gatewayRefs,
			http: gatewayRefs.flatMap(({ name, kind, group }) =>
				httpListeners.map((listener) => ({ name, kind, group, sectionName: listener.name })),
			),
			https: gatewayRefs.flatMap(({ name, kind, group }) =>
				httpsListeners.map((listener) => ({ name, kind, group, sectionName: listener.name })),
			),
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
