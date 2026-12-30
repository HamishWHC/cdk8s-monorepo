# Homelab observability

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: none (uses Longhorn and Pocket ID, both built)

## Goal

Metrics, logs and alerts for the cluster and everything on it, viewed in one Grafana that I sign in to with Pocket ID. Traces are maybe; see the open questions.

## Decisions so far

- **No kube-prometheus-stack.** It's one huge chart that owns too much. Each piece is installed on its own with `HelmRelease`, and the CRDs come with their component.
- **The Grafana stack is the default**: Grafana, Loki, and Tempo if traces happen. Mimir is out: it's microservices plus object storage, built for far more than three nodes.
- **Grafana signs in with an `OIDCClient`.** That also covers the TODO for the first OIDC-native app.
- **The existing `features.monitoring` toggle** (on in prod, off locally) turns all of this on and off. Today it only turns on Cilium's ServiceMonitors and dashboards, so prod synthesises ServiceMonitors with no CRD to receive them. This plan fixes that.

## Proposal

**Metrics: Prometheus through prometheus-operator (recommended).**

- The operator chart brings the `monitoring.coreos.com` CRDs: `ServiceMonitor`, `PodMonitor`, `PrometheusRule`, `Prometheus` and `Alertmanager`. Cilium, CNPG, Longhorn, Flux, Envoy Gateway and the rest already emit these, natively and without conversion.
- One `Prometheus` CR (one replica) on a Longhorn volume, with 30 days of retention. It selects monitors from every namespace.
- **kube-state-metrics and node-exporter**, each from its own prometheus-community chart.
- **Kubelet and cAdvisor** come from a `ServiceMonitor` on the kubelet. kube-prometheus-stack normally provides it, so we write it ourselves.
- **Rules and dashboards:**
    - The kubernetes-mixin rules, vendored as rendered YAML into `PrometheusRule` constructs. They need regenerating on upgrade, but they're small.
    - The dotdc Kubernetes dashboards, vendored as JSON.

**Talos control plane:**

- etcd serves metrics with `listen-metrics-urls: http://0.0.0.0:2381` (plain HTTP, so no client certificates are needed).
- The controller-manager and scheduler get `bind-address: 0.0.0.0`.
- These patches go in `patches/controlplane.yaml`, and you apply them with `just talos-apply` yourself.

**Logs: Loki, monolithic (single binary).**

- The chart now lives in grafana-community/helm-charts.
- It uses filesystem storage on a Longhorn volume, with 14 days of retention. It moves to the NAS's S3 once that exists, the same as backups.
- **Grafana Alloy** runs as a DaemonSet that tails pod logs and ships them to Loki. Alloy can also take OTLP later, if traces happen.
- Envoy access logs already go to stdout, so they arrive with no extra setup.

**Alerting: Alertmanager**, from prometheus-operator. Rules from the mixins and from the components' charts fire there. Grafana alerting stays off, so there's one place for alerts. The receiver is an open question.

**Grafana: the Grafana chart (community) plus its dashboard sidecar.**

- The sidecar loads every ConfigMap labelled `grafana_dashboard` in any namespace. That's how the Cilium, CNPG and Longhorn charts ship their dashboards, and their `grafana_folder` annotations sort them into folders.
- Our own dashboards use a small `GrafanaDashboard` construct that wraps that ConfigMap.
- Datasources (Prometheus, Loki, Alertmanager) are provisioned in the values.
- Sign-in is generic OAuth through an `OIDCClient`:
    - `admins` maps to Admin.
    - Who else may sign in (and as Viewer) is an open question.
    - Local login is off.
- It has a route at `grafana.<domain>` through the internal gateway.

### Construct tree

```text
RootConstruct ("default")
├─ system: SystemChartsConstruct ("sys")
│  └─ prometheusOperator: PrometheusOperatorChart ("prometheus-operator")   [ns monitoring]
│     └─ release: HelmRelease ("default")          // prometheus-operator chart, CRDs included
└─ core: CoreChartsConstruct ("core")
   ├─ pocketId …
   ├─ metrics: MetricsChart ("metrics")            [ns monitoring]
   │  ├─ prometheus: Prometheus ("prometheus")     // custom construct over the Prometheus CR
   │  ├─ alertmanager: Alertmanager ("alertmanager")   // custom construct; receiver from config
   │  ├─ kubeStateMetrics: HelmRelease ("kube-state-metrics")
   │  ├─ nodeExporter: HelmRelease ("node-exporter")
   │  ├─ kubelet: ServiceMonitor ("kubelet")       // kubelet + cAdvisor
   │  ├─ controlPlane: ControlPlaneMonitors ("control-plane")   // etcd, controller-manager, scheduler
   │  ├─ rules: PrometheusRules ("kubernetes-mixin") // wraps PrometheusRule, from vendored YAML
   │  └─ dashboards: GrafanaDashboard[] ("kubernetes-*")
   ├─ logs: LogsChart ("logs")                     [ns monitoring]
   │  ├─ loki: HelmRelease ("loki")
   │  └─ alloy: HelmRelease ("alloy")
   └─ grafana: GrafanaChart ("grafana")            [ns monitoring]
      ├─ oidc: OIDCClient ("oidc")
      ├─ release: HelmRelease ("default")          // sidecar on, datasources, generic OAuth
      ├─ gateway: HTTPGateway / route: HttpRoute
```

- `ServiceMonitor` and the other CRDs get thin custom constructs (`ServiceMonitor`, `PrometheusRules`, `GrafanaDashboard`) when we have more than one use. Other charts then add monitors through them.
- The charts that emit monitors only when `features.monitoring` is on (today Cilium) keep doing so. Once this exists, the chart flags for CNPG, Longhorn, Envoy Gateway, Flux, cert-manager and ESO get turned on too.

## Work

1. Import the prometheus-operator CRDs and add `PrometheusOperatorChart`.
2. `MetricsChart`: Prometheus, kube-state-metrics, node-exporter, and the kubelet monitor.
3. The Talos control-plane patches and `ControlPlaneMonitors`.
4. Vendor the mixin rules and dashboards. Add `PrometheusRules` and `GrafanaDashboard`.
5. `GrafanaChart` with Pocket ID sign-in. Check the OIDC-native client end to end, which closes that TODO.
6. `LogsChart`: Loki and Alloy.
7. Alertmanager and its receiver.
8. Turn on the components' monitors and dashboards.
9. Docs: `docs/observability.md`.

Each step is tested on the local cluster, with `features.monitoring` turned on there.

## Alternatives considered

- **VictoriaMetrics** (operator, VMSingle and VMAgent):
    - It's lighter, and its operator converts ServiceMonitors.
    - But it still needs the prometheus-operator CRDs installed for that conversion, and recent operator versions have hung when one of those CRDs is missing.
    - The R730s have RAM to spare, so being lighter doesn't buy much here.
    - It stays the fallback if Prometheus's memory becomes a problem.
- **VictoriaLogs** instead of Loki: simpler and lighter, but it sits outside the Grafana stack. Loki first.
- **grafana-operator** (dashboards and datasources as CRDs):
    - It would give typed constructs.
    - But chart-shipped dashboards are ConfigMaps in other namespaces, which the sidecar picks up with no extra work.
- **kube-prometheus-stack:** rejected (see the decisions).

## Open questions

1. **Prometheus or VictoriaMetrics?** I recommend Prometheus.
2. **Traces:** add Tempo (monolithic) and Envoy Gateway tracing now, or later?
3. **The alert receiver:** ntfy, Discord, email, Pushover, or something else?
4. **Grafana access:** admins only, or `family` as Viewers too?
5. **Retention:** 30 days of metrics and 14 days of logs on Longhorn. Are those fine until the NAS exists?

## Done when

- Grafana at `grafana.<domain>` signs me in with Pocket ID.
- The cluster, node, Cilium, CNPG and Longhorn dashboards have data.
- Pod logs are searchable in Grafana.
- A test alert reaches the receiver.
- Everything was tested locally, and the docs are written.
