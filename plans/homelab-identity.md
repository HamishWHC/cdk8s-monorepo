# Homelab identity

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: homelab-secrets.md, homelab-postgres.md

## Goal

One sign-in for every app: an OIDC provider whose clients and groups are defined by the apps' own charts, while people and their memberships are managed in a UI.

## Decisions so far

- **Pocket ID**, managed by the community [pocket-id-operator](https://github.com/aclerici38/pocket-id-operator) (CRDs for groups and OIDC clients; client credentials land in Kubernetes Secrets). Research: the "Homelab IDP" T3 thread. Rauthy is the fallback if the young operator is a problem.
- **Users aren't declarative.** People and group membership are managed in Pocket ID's admin UI. `PocketIDUserGroup.spec.users` is never set (setting it would replace UI-managed membership); no `PocketIDUser` resources.
- **Apps define their own groups**, which can inherit base groups.
- **Base groups:** `family` (me and my parents), `extended-family` (inherits `family`), `friends`. `admins` isn't in the hierarchy: it's added implicitly to every client's allowed groups.
- **OpenLDAP, phpLDAPadmin and the Authelia stub are removed.** LLDAP (as the place users are managed, synced into Pocket ID) only if an app ever needs LDAP.
- **Apps without OIDC** are gated by Envoy Gateway's own OIDC (`SecurityPolicy`) with authorization on the groups claim.

## Proposal

### Construct tree

```text
system: SystemChartsConstruct
└─ pocketIdOperator: PocketIDOperatorChart ("pocket-id-operator")   // CRDs are cluster-wide
   ├─ crds: Include ("crds")                     // if published separately; otherwise the release installs them
   └─ release: HelmRelease ("default")

core: CoreChartsConstruct ("core")
└─ pocketId: PocketIDChart ("pocket-id")         [ns auth]
   ├─ database: PostgresCluster ("db")
   ├─ encryptionKey: GeneratedSecret ("encryption-key")
   ├─ instance: PocketIDInstance ("default")     // operator CRD
   ├─ gateway: HTTPGateway ("gateway")           // auth.<main domain>
   ├─ route: HttpRoute ("route")
   ├─ admins: IdPGroup ("admins")
   └─ groups: { family, extendedFamily, friends }: IdPGroup

IdPGroup (id)                                    // members managed in the UI
└─ group: PocketIDUserGroup ("default")
   props: { name; displayName?; inherits?: IdPGroup[] }
   exposes groupNames: its own name plus every inherited group's, transitively

OIDCClient (id)                                  // finds the Pocket ID instance via context
└─ client: PocketIDOIDCClient ("default")
   props: { redirectUris; allowedGroups: IdPGroup[]; pkce?; public?; logoUrl?; … }
   allowedUserGroups = admins + the expanded groupNames, always set explicitly
   (an unset list admits everyone)
   exposes clientId, issuerUrl, discoveryUrl, and the operator's `<name>-oidc-credentials`
   Secret through the shared secret interface

SSOGate (id)                                     // for apps without OIDC
├─ client: OIDCClient ("client")
└─ policy: SecurityPolicy ("default")            // Envoy Gateway OIDC on the route, plus authorization
                                                 // requiring one of the allowed groups in the groups claim
   props: { route: HttpRoute; allowedGroups: IdPGroup[] }
```

An app chart, e.g. Jellyfin:

```text
users = new IdPGroup(this, "users", { name: "jellyfin-users", inherits: [extendedFamily] })
new OIDCClient(this, "oidc", { allowedGroups: [users] })
// allows admins, jellyfin-users, extended-family and family
```

Apps that map roles from the groups claim are configured with the expanded `groupNames`.

## Known problems

- The operator is young (v1.0 on 11 Dec 2026, one maintainer).
- Unknown: whether deleting a CRD resource deletes the object in Pocket ID. Test before relying on it.
- Envoy Gateway has an open issue about combining OIDC with claim-based authorization ([#8649](https://github.com/envoyproxy/gateway/issues/8649)); oauth2-proxy is the fallback for `SSOGate`.

## Done when

- Pocket ID runs from cdk8s on the local cluster, with the base groups.
- The debug app sits behind an `SSOGate`, and one OIDC-native app signs in with an `OIDCClient`.
- OpenLDAP, phpLDAPadmin and Authelia are gone.
