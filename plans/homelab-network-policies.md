# Homelab network policies: allow-lists everywhere

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: none (homelab-networking.md's Envoy policy is the first one)

## Goal

- Every pod only accepts traffic that something declared it needs. Nothing is open by default.
- The policies come from the code that creates the traffic, so they can't drift from it: a route allows the gateway to its backend, a monitor allows Prometheus to its target, a database allows its clients.
- Breaking changes show up locally before they reach the real cluster.

## Decisions so far

- **Allow-lists, not deny rules.** A Cilium policy with an ingress allow rule puts the pods it selects into default deny, so every pod gets one.
- **Ingress first.** Egress (ACME, 1Password, S3, chart repositories, the edge VPS) is a later stage, once ingress is settled.
- **Cilium's policies** (`CiliumNetworkPolicy`, and `CiliumClusterwideNetworkPolicy` for the baseline), not Kubernetes `NetworkPolicy`: they have entities (`kube-apiserver`, `host`, `world`), which webhooks and the LoadBalancer need.
- **The Envoy pods' policy is the first** (homelab-networking.md, step 3): the LAN ports from anywhere, the public port from `cloudflared`, metrics from Prometheus.

## Proposal

### A baseline that denies

A `CiliumClusterwideNetworkPolicy` selecting every pod, with only what everything needs:

- From the node (probes). Cilium allows this anyway; the policy says it explicitly.
- Nothing else. Without a pod's own policy, it accepts only probes.

`kube-system`'s own components (Cilium, CoreDNS, the API server's static pods) are excluded at first and handled one by one, since breaking them breaks the cluster.

### Policies generated from what creates the traffic

| Traffic                               | Declared by                                                                                       | Generates                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Envoy → an app's backend              | `HttpRoute`s attached to a `VirtualHost`                                                          | allow from the Envoy pods to the backend Service's pods and target port                       |
| Prometheus → a target                 | `PodMonitor`/`ServiceMonitor` (and `selfMonitor`)                                                 | allow from Prometheus's pods to the monitored pods and port                                   |
| Alloy → pod logs, apps → Alloy's OTLP | the logs chart, `traceTo`                                                                         | allow to Alloy's OTLP ports from the tracing apps                                             |
| An app → Postgres                     | `PostgresCluster` clients (the app's chart)                                                       | allow from the app's pods to the cluster's pooler or instances, and the operator to instances |
| Envoy (SSOGate) and apps → Pocket ID  | `SSOGate`, `OIDCClient`, `serviceRefFrom`                                                         | allow to Pocket ID's Service from those pods                                                  |
| Grafana → its datasources             | the Grafana chart                                                                                 | allow to Prometheus, Loki, Tempo and Alertmanager                                             |
| The API server → webhooks             | each chart with a webhook (cert-manager, ESO, CNPG, Longhorn, Envoy Gateway, prometheus-operator) | allow from `kube-apiserver` to the webhook port                                               |
| Operators and their own pods          | each operator's chart                                                                             | allow within the namespace where the chart needs it                                           |

- A small helper construct (`AllowIngress`) wraps `CiliumNetworkPolicy` with a typed API: target pods, sources (pods, entities), ports. The table's constructs use it, and so does hand-written code for anything left over.
- Each `PodSelector` comes from the construct that owns the pods (as `Prometheus.pods` does now), never retyped labels.

### Finding what's missing

- **Audit mode first.** Cilium's policy audit mode (`policyAuditMode`) logs what would be dropped without dropping it. Hubble shows the verdicts (`hubble observe --verdict AUDIT`).
- **Locally:** turn on audit mode on the local cluster, run through the apps (sign-in, Grafana, a Postgres-backed app), and add policies until Hubble shows no audit drops. Then turn enforcement on and repeat.
- **Real cluster:** deploy in audit mode, watch for a few days, then enforce.
- An alert on Hubble's policy drop metric (`hubble_drop_total{reason="POLICY_DENIED"}`) catches what was missed later.

## Work

1. `AllowIngress` and the baseline policy, with audit mode on, locally.
2. Generated policies: routes, monitors, Postgres clients, Pocket ID, Grafana, webhooks.
3. The third-party charts' own traffic (Flux, cert-manager, ESO, CNPG, Longhorn, Loki, Tempo, Alloy), from Hubble's audit drops.
4. Enforce locally; fix what breaks.
5. The real cluster: audit, then enforce. The drop alert.
6. Docs: `docs/network-policies.md`. Then delete this plan.

## Alternatives considered

- **Deny rules for specific ports** (what the Envoy policy did at first): leaves everything else open.
- **Kubernetes `NetworkPolicy`:** no entities, so webhooks and node traffic need CIDRs.
- **Hand-written policies per chart:** drift from the routes, monitors and clients they describe.

## Open questions

- Egress: in this plan as a later stage, or a separate plan?
- `kube-system`: which of its components get policies, and when?
- Cilium's host firewall for the Talos nodes themselves: in scope, or separate?

## Done when

- Every pod outside `kube-system` is selected by a policy, and the real cluster enforces them.
- Hubble shows no policy drops in normal use, and the drop alert is in place.
