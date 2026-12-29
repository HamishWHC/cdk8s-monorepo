# Identity

One sign-in for every app: [Pocket ID](https://pocket-id.org), an OIDC provider that signs in with passkeys. Apps define their own OIDC clients and groups in their charts. People and group membership live in Pocket ID's admin UI.

## Pocket ID

- **The operator:** [pocket-id-operator](https://pocket-id-operator.pages.dev) (`charts/system/pocket-id-operator.ts`, in `pocket-id-operator`) runs Pocket ID, and keeps its groups, clients and users in step with their resources. Deleting a resource deletes the object in Pocket ID (checked with a group). It's a young, one-maintainer project; Rauthy is the fallback if it goes badly.
- **Pocket ID itself:** `charts/core/pocket-id.ts`, in `auth`, at `auth.<main domain>` on both gateways (apps outside the house sign in through it too).
- **Stateless:** Postgres (a `PostgresCluster`) holds the data and the uploaded files (`fileBackend: database`), so there's no volume. The encryption key is a `GeneratedSecret` (`auth/encryption-key` in 1Password): without it the data is unreadable.

## My account

My admin account is the only user declared here (`identity.admin` in the config). Everyone else signs up or is added in the UI. The account is created with a one-time login code, so nobody can claim Pocket ID's first-run setup page before me:

1. Within an hour of the first deploy, open the link in the Secret `auth/<username>-login-code` (key `url`) and register a passkey.
2. If the code has expired, ask for a new one: `kubectl -n auth annotate pocketiduser <username> pocketid.internal/generate-login-code=true`.
3. Add myself to the `admins` group in the UI. Being a Pocket ID admin doesn't put me in it, and only the group gets me into apps.

## Groups

`IdPGroup` (`src/constructs/idp-group.ts`) is a Pocket ID group. Its members are managed in the UI, never here.

- **Base groups**, in the Pocket ID chart: `family` (me and my parents), `extended-family` (inherits `family`), and `friends`.
- **`admins`** is allowed into every client.
- **Apps define their own groups**, inheriting the base ones. Group names are global, so prefix them with the app:

```ts
const { groups } = getCoreCharts(this).pocketId;
const users = new IdPGroup(this, "users", { name: "jellyfin-users", inherits: [groups.extendedFamily] });
```

Pocket ID has no nested groups, so inheritance happens in the clients: a client that allows `jellyfin-users` also allows `extended-family` and `family`. For apps that map roles from the groups claim, `users.groupNames` lists every name that counts as the group.

## Apps with OIDC: `OIDCClient`

```ts
const oidc = new OIDCClient(this, "oidc", {
	callbackUrls: ["https://jellyfin.example/sso/callback"],
	allowedGroups: [users],
});
container.env.addVariable("OIDC_CLIENT_SECRET", oidc.credentials.envValue("client_secret"));
```

- **Client IDs** are `<namespace>-<path within the chart>` by default (e.g. `jellyfin-oidc`), so they're known when synthesising.
- **The operator writes a Secret, `<client ID>-oidc`,** with `client_id`, `client_secret`, `issuer_url`, `discovery_url` and the other endpoints (`credentials`). `issuerUrl` and `discoveryUrl` are on the construct too.
- **Allowed groups:** admins, plus `allowedGroups` and the groups they inherit. The list is never empty, since Pocket ID lets everyone into a client without groups.
- **No consent screen** (they're all my apps) and PKCE on, by default.

## Apps without OIDC: `SSOGate`

```ts
new SSOGate(this, "sso", { route: this.route, hostname, allowedGroups: [groups.family] });
```

`SSOGate` (`src/constructs/sso-gate.ts`) is an `OIDCClient` and an Envoy Gateway `SecurityPolicy` on the app's route:

- **Envoy signs the user in** (`/oauth2/callback`), and checks the ID token's `groups` claim against the allowed groups (a JWT check reading the ID token cookie, which is why token encryption is off).
- **Sign out** at `/oauth2/logout`.
- **Envoy reaches Pocket ID's Service directly**, not through the gateway, so it needs neither DNS nor a public certificate. The endpoints are given rather than discovered for the same reason. `PocketIDChart.serviceRefFrom` adds the `ReferenceGrant`, one per namespace.

The debug app is gated for `family`, and Longhorn's UI for admins. Longhorn is a system chart, built before Pocket ID, so its gate is added in `RootConstruct` once the core charts exist.

## Where these work

`IdPGroup`, `OIDCClient` and `SSOGate` find Pocket ID with `getCoreCharts(scope)`, so they only work in charts built after the core charts (the apps), or added once they exist, as Longhorn's gate is.
