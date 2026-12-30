import { Construct } from "constructs";
import { getCoreCharts, getRootConstruct } from "../charts";
import { PocketIdoidcClient } from "../imports/pocketid.internal";
import type { PocketIDChart } from "../charts/core/pocket-id";
import type { IdPGroup } from "./idp-group";
import { ExistingSecret, type SecretSource } from "./secret-source";

export interface OIDCClientProps {
	callbackUrls: string[];
	logoutCallbackUrls?: string[];
	/** Who may sign in, besides admins (always allowed). Inherited groups are allowed too. */
	allowedGroups: IdPGroup[];
	/** The client's name in Pocket ID's UI. @default the client ID */
	displayName?: string;
	/**
	 * The client ID. @default the construct's path below the root construct, e.g. `apps-debug-sso-client`
	 */
	clientId?: string;
	/** A public client (e.g. a single-page app) has no secret. @default false */
	public?: boolean;
	/** @default true */
	pkce?: boolean;
	/** Every client is one of my own apps, so there's nothing to consent to. @default true */
	skipConsent?: boolean;
	/** Where the "apps" page in Pocket ID links to. */
	launchUrl?: string;
	/** A [dashboard icon](https://dashboardicons.com) name for the client's logo. @default no logo */
	logoName?: string;
	/** The credentials Secret's key for the client secret. @default "client_secret" */
	clientSecretKey?: string;
	/** For clients in the core charts, which are built before `getCoreCharts` works. @default the core charts' */
	pocketId?: PocketIDChart;
}

/**
 * An OIDC client in Pocket ID, for apps that sign in with OIDC themselves (for the rest, see `SSOGate`).
 *
 * The operator writes the client's details to a Secret in the chart's namespace (`credentials`), under the keys
 * `client_id`, `client_secret` (see `clientSecretKey`), `issuer_url`, `discovery_url`, and the other endpoints.
 */
export class OIDCClient extends Construct {
	readonly clientId: string;
	readonly issuerUrl: string;
	readonly discoveryUrl: string;
	/** The groups that may sign in: admins, the allowed groups, and the groups they inherit from. */
	readonly allowedGroupNames: string[];
	client: PocketIdoidcClient;
	credentials: SecretSource;

	constructor(scope: Construct, id: string, props: OIDCClientProps) {
		super(scope, id);

		// The path is unique across the app, so default client IDs can't collide.
		const root = getRootConstruct(this);
		const path = this.node.scopes.slice(root.node.scopes.length).map((construct) => construct.node.id);
		this.clientId = props.clientId ?? path.join("-");

		const pocketId = props.pocketId ?? getCoreCharts(this).pocketId;
		this.issuerUrl = pocketId.url;
		this.discoveryUrl = `${pocketId.url}/.well-known/openid-configuration`;

		// Pocket ID admits everyone to a client without groups, so the list always has at least admins.
		const groups = new Set([pocketId.admins, ...props.allowedGroups.flatMap((group) => group.expanded)]);
		this.allowedGroupNames = [...groups].map((group) => group.name);
		const secretName = `${this.clientId}-oidc`;

		this.client = new PocketIdoidcClient(this, "default", {
			metadata: { name: this.clientId },
			spec: {
				clientId: this.clientId,
				name: props.displayName ?? this.clientId,
				callbackUrls: props.callbackUrls,
				logoutCallbackUrls: props.logoutCallbackUrls,
				allowedUserGroups: [...groups].map((group) => ({ name: group.group.name, namespace: group.namespace })),
				isPublic: props.public ?? false,
				pkceEnabled: props.pkce ?? true,
				skipConsent: props.skipConsent ?? true,
				launchUrl: props.launchUrl,
				logo: props.logoName ? { nameOverride: props.logoName } : { autoGenerate: false },
				secret: {
					name: secretName,
					keys: props.clientSecretKey ? { clientSecret: props.clientSecretKey } : undefined,
				},
			},
		});

		this.credentials = new ExistingSecret(this, "credentials", secretName);
	}
}
