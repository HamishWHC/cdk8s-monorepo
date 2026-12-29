import { Construct } from "constructs";
import { getCoreCharts } from "../charts";
import { namespaceOf } from "../charts/system/namespaces";
import {
	SecurityPolicy,
	SecurityPolicySpecAuthorizationDefaultAction,
	SecurityPolicySpecAuthorizationRulesAction,
	SecurityPolicySpecAuthorizationRulesPrincipalJwtClaimsValueType,
} from "../imports/gateway.envoyproxy.io";
import type { HttpRoute } from "../imports/gateway.networking.k8s.io";
import type { IdPGroup } from "./idp-group";
import { OIDCClient } from "./oidc-client";

export interface SSOGateProps {
	/** The route to put sign-in in front of. */
	route: HttpRoute;
	/** The route's hostname, for the sign-in callback. */
	hostname: string;
	/** Who may through, besides admins. Inherited groups may too. */
	allowedGroups: IdPGroup[];
	/** The app's name in Pocket ID's UI. */
	displayName?: string;
	/** A [dashboard icon](https://dashboardicons.com) name for the app's logo in Pocket ID. */
	logoName?: string;
}

const CALLBACK_PATH = "/oauth2/callback";
const LOGOUT_PATH = "/oauth2/logout";

/**
 * Sign-in with Pocket ID in front of an app that has none, by Envoy Gateway (a `SecurityPolicy` on the app's route).
 *
 * Envoy signs the user in, then checks the ID token's groups claim, since a client's allowed groups only apply when
 * signing in to it. Sign out at `/oauth2/logout`.
 */
export class SSOGate extends Construct {
	client: OIDCClient;
	policy: SecurityPolicy;

	constructor(scope: Construct, id: string, props: SSOGateProps) {
		super(scope, id);

		const pocketId = getCoreCharts(this).pocketId;
		const origin = `https://${props.hostname}`;

		this.client = new OIDCClient(this, "client", {
			callbackUrls: [`${origin}${CALLBACK_PATH}`],
			logoutCallbackUrls: [origin],
			allowedGroups: props.allowedGroups,
			launchUrl: origin,
			displayName: props.displayName,
			logoName: props.logoName,
			// Envoy reads the client secret from this key.
			clientSecretKey: "client-secret",
		});

		// Envoy reaches Pocket ID's Service directly rather than through the gateway, so it needs no DNS or public
		// certificate (local clusters have neither).
		const backendRefs = [pocketId.serviceRefFrom(namespaceOf(this))];
		const idTokenCookie = `IdToken-${this.client.clientId}`;

		this.policy = new SecurityPolicy(this, "default", {
			spec: {
				targetRefs: [{ group: "gateway.networking.k8s.io", kind: "HTTPRoute", name: props.route.name }],
				oidc: {
					provider: {
						issuer: pocketId.url,
						// Given rather than discovered, since discovery wouldn't use backendRefs.
						authorizationEndpoint: `${pocketId.url}/authorize`,
						tokenEndpoint: `${pocketId.url}/api/oidc/token`,
						endSessionEndpoint: `${pocketId.url}/api/oidc/end-session`,
						backendRefs,
					},
					clientId: this.client.clientId,
					clientSecret: { name: this.client.credentials.secretName },
					scopes: ["openid", "profile", "email", "groups"],
					redirectUrl: `${origin}${CALLBACK_PATH}`,
					logoutPath: LOGOUT_PATH,
					cookieNames: { idToken: idTokenCookie },
					// The JWT check below reads the ID token from its cookie, which it can't if it's encrypted.
					disableTokenEncryption: true,
					refreshToken: true,
				},
				jwt: {
					providers: [
						{
							name: "pocket-id",
							issuer: pocketId.url,
							audiences: [this.client.clientId],
							remoteJwks: { uri: `${pocketId.url}/.well-known/jwks.json`, backendRefs },
							extractFrom: { cookies: [idTokenCookie] },
						},
					],
				},
				authorization: {
					defaultAction: SecurityPolicySpecAuthorizationDefaultAction.DENY,
					rules: [
						{
							name: "allowed-groups",
							action: SecurityPolicySpecAuthorizationRulesAction.ALLOW,
							principal: {
								jwt: {
									provider: "pocket-id",
									claims: [
										{
											name: "groups",
											valueType:
												SecurityPolicySpecAuthorizationRulesPrincipalJwtClaimsValueType.STRING_ARRAY,
											values: this.client.allowedGroupNames,
										},
									],
								},
							},
						},
					],
				},
			},
		});
	}
}
