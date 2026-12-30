# Homelab observability

Repo: cdk8s-monorepo (apps/homelab)
Status: in progress
Depends on: none (uses Longhorn and Pocket ID, both built)

## Goal

Metrics, logs, traces and alerts for the cluster and everything on it, viewed in one Grafana that I sign in to with Pocket ID.

## Decisions so far

- **No kube-prometheus-stack.** It's one huge chart that owns too much. Each piece is installed on its own with `HelmRelease`, and the CRDs come with their component.
- **The Grafana stack**: Grafana, Loki and Tempo. For metrics, Prometheus versus Mimir is still open (see Metrics).
- **Traces now:** Tempo, with tracing turned on in everything we already run that can emit it.
- **Alerts go to Discord.**
- **Grafana roles come from Pocket ID groups**: `grafana-viewers`, `grafana-editors` and `grafana-admins`, all empty for now, so only Pocket ID admins get in. I can give friends view or edit access by adding them to a group.
- **Metrics: Prometheus for now**, with Mimir after the NAS (see Metrics).
- **Control-plane traces too** (API server, kubelet, etcd), sampled.
- **Retention:** 30 days of metrics, 14 days of logs and 7 days of traces, on Longhorn until the NAS exists. Everything that should move to the NAS is in the TODO, under "Once the NAS is ready".
- **Grafana signs in with an `OIDCClient`.** That also covers the TODO for the first OIDC-native app.
- **The existing `features.monitoring` toggle** (on in prod, off locally) turns all of this on and off. Today it only turns on Cilium's ServiceMonitors and dashboards, so prod synthesises ServiceMonitors with no CRD to receive them. This plan fixes that.

## Proposal

**Metrics: Prometheus for now; Mimir after the NAS.**

Both store the same data and speak PromQL, and Grafana treats them the same. Either way, prometheus-operator's CRDs are what the components' charts emit, so scraping is driven by ServiceMonitors.

|                | Prometheus (prometheus-operator)                                    | Mimir                                                                                                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shape          | One `Prometheus` CR: scrapes, stores and evaluates rules in one pod | A store that receives remote writes. Something else scrapes: Prometheus in agent mode, or Alloy                                                                                                                                         |
| Storage        | Its own TSDB on a Longhorn volume                                   | Object storage. The filesystem backend is single-node only, so it's really for when the NAS's S3 exists                                                                                                                                 |
| Install        | The operator chart plus a CR                                        | `mimir-distributed` is microservices. Since 3.0, its default ingest-storage architecture needs Kafka, and the chart's bundled Kafka is "demo only". A "classic" preset turns that off. Monolithic mode means writing our own Deployment |
| Long retention | Limited by the volume, and slower queries over long ranges          | Cheap months or years in object storage, with downsampled queries                                                                                                                                                                       |
| HA             | Two replicas, each scraping, with duplicates                        | Replicated ingestion with deduplication                                                                                                                                                                                                 |
| Pieces to run  | 1                                                                   | 3+ (scraper, Mimir components, maybe Kafka), each with its own failure modes                                                                                                                                                            |

Prometheus now (decided), because:

- Mimir's advantages are long retention and scale. The first needs the NAS's S3, and three nodes don't need the second.
- When the NAS is ready, Mimir can come in additively: Prometheus `remoteWrite`s to it for long-term storage and keeps a short local window. That's on the NAS list.

With Prometheus:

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
- **Grafana Alloy** runs as a DaemonSet that tails pod logs and ships them to Loki. The same Alloy receives traces (below).
- Envoy access logs already go to stdout, so they arrive with no extra setup.

**Traces: Tempo, monolithic** (the `tempo` chart, in grafana-community).

- It uses filesystem storage on a Longhorn volume, with 7 days of retention.
- **Alloy is the OTLP endpoint for everything.** It adds Kubernetes attributes (namespace, pod, workload) and forwards to Tempo, so apps never point at Tempo directly.
- Tempo's metrics-generator writes service graphs and span metrics to Prometheus, through its remote-write receiver.
- Grafana's datasources link traces to logs (by trace ID) and to metrics (by exemplars).
- **What gets tracing**, from what we already run:
    - **Envoy Gateway's proxies:** the `EnvoyProxy` telemetry block that's already sketched in `envoy-gateway-class.ts`. Every request through a gateway becomes a span, and the trace context propagates to apps. The sampling rate starts at 100% (it's a homelab) and can be lowered later.
    - **Pocket ID:** the operator's `tracing` field on the instance, plus `OTEL_EXPORTER_OTLP_ENDPOINT` through `env`. Its `metrics` field also gets a ServiceMonitor.
    - **Grafana** traces its own requests and queries.
    - **The Kubernetes API server, kubelet and etcd** support OpenTelemetry tracing. They need Talos patches: an API server `TracingConfiguration` file, `tracing` in the kubelet config, and etcd's distributed-tracing flags. Sampling starts at 1%, because the API server is chatty, and can be raised while I'm looking at something. You apply them with `just talos-apply`. The OTLP endpoint has to be reachable from the host network: a NodePort or `hostPort` on Alloy's OTLP receiver, since these run outside pods' DNS.
    - **Hubble's** HTTP metrics already have exemplars turned on, so Cilium's flow metrics link to traces whenever requests carry a `traceparent` header.
    - Cilium, CNPG, Longhorn, Flux, cert-manager, ESO and Reloader don't emit traces.
    - The observability stack doesn't trace itself (Prometheus, Loki, Tempo, Alloy). It would mostly be noise.

**Alerting: Alertmanager**, from prometheus-operator.

- Rules from the mixins and from the components' charts fire there. Grafana alerting stays off, so there's one place for alerts.
- Alerts go to a Discord channel through Alertmanager's native `discord_configs`.
- The webhook URL comes from the 1Password item `monitoring/alertmanager-discord` (field `webhookUrl`) through a `OnePasswordSecret`, and is mounted as `webhook_url_file`.
- The local cluster doesn't have the item, so locally there's a null receiver.

**Grafana: the Grafana chart (community) plus its dashboard sidecar.**

- The sidecar loads every ConfigMap labelled `grafana_dashboard` in any namespace. That's how the Cilium, CNPG and Longhorn charts ship their dashboards, and their `grafana_folder` annotations sort them into folders.
- Our own dashboards use a small `GrafanaDashboard` construct that wraps that ConfigMap.
- Datasources (Prometheus, Loki, Tempo, Alertmanager) are provisioned in the values.
- Sign-in is generic OAuth through an `OIDCClient` with `allowedGroups: [viewers, editors, admins]`:
    - There are three `IdPGroup`s in `GrafanaChart`: `grafana-viewers` ("Grafana viewers"), `grafana-editors` ("Grafana editors") and `grafana-admins` ("Grafana admins"). They start empty, and membership is set in Pocket ID's UI.
    - Roles come from the `groups` claim through `role_attribute_path`:
        - Pocket ID `admins` and `grafana-admins` map to Admin.
        - `grafana-editors` maps to Editor.
        - `grafana-viewers` maps to Viewer.
        - The highest role wins.
    - `role_attribute_strict` is on, so a token with none of these groups is refused, even if Pocket ID let it through.
    - Grafana's server-admin role (`allow_assign_grafana_admin`) goes only to Pocket ID `admins`.
    - Local login is off.
- It has a route at `grafana.<domain>` through the internal gateway.

### Construct tree

```text
RootConstruct ("default")
├─ system: SystemChartsConstruct ("sys")
│  ├─ prometheusOperator: PrometheusOperatorChart ("prometheus-operator")   [ns monitoring]
│  │  └─ release: HelmRelease ("default")          // prometheus-operator chart, CRDs included
│  └─ envoyGateway …                               // EnvoyProxy telemetry.tracing → Alloy (OTLP)
└─ core: CoreChartsConstruct ("core")
   ├─ pocketId …
   ├─ metrics: MetricsChart ("metrics")            [ns monitoring]
   │  ├─ prometheus: Prometheus ("prometheus")     // custom construct over the Prometheus CR
   │  ├─ alertmanager: Alertmanager ("alertmanager")   // custom construct; Discord receiver
   │  ├─ discordWebhook: OnePasswordSecret ("discord-webhook")   // monitoring/alertmanager-discord
   │  ├─ kubeStateMetrics: HelmRelease ("kube-state-metrics")
   │  ├─ nodeExporter: HelmRelease ("node-exporter")
   │  ├─ kubelet: ServiceMonitor ("kubelet")       // kubelet + cAdvisor
   │  ├─ controlPlane: ControlPlaneMonitors ("control-plane")   // etcd, controller-manager, scheduler
   │  ├─ rules: PrometheusRules ("kubernetes-mixin") // wraps PrometheusRule, from vendored YAML
   │  └─ dashboards: GrafanaDashboard[] ("kubernetes-*")
   ├─ logs: LogsChart ("logs")                     [ns monitoring]
   │  ├─ loki: HelmRelease ("loki")
   │  └─ alloy: HelmRelease ("alloy")              // pod logs → Loki; OTLP in → Tempo
   ├─ traces: TracesChart ("traces")               [ns monitoring]
   │  └─ tempo: HelmRelease ("tempo")              // metrics-generator → Prometheus
   └─ grafana: GrafanaChart ("grafana")            [ns monitoring]
      ├─ roles: { viewers, editors, admins }       // IdPGroup ("viewers"|"editors"|"admins"),
      │                                            // named grafana-<role>; members set in the UI
      ├─ oidc: OIDCClient ("oidc")                 // allowedGroups: all three; Pocket ID admins always
      ├─ release: HelmRelease ("default")          // sidecar on, datasources, generic OAuth
      ├─ gateway: HTTPGateway / route: HttpRoute
```

- `ServiceMonitor` and the other CRDs get thin custom constructs (`ServiceMonitor`, `PrometheusRules`, `GrafanaDashboard`) when we have more than one use. Other charts then add monitors through them.
- The charts that emit monitors only when `features.monitoring` is on (today Cilium) keep doing so. Once this exists, the chart flags for CNPG, Longhorn, Envoy Gateway, Flux, cert-manager and ESO get turned on too.
- Pocket ID's tracing and metrics are set in `PocketIDChart`. The endpoint is a getter on the core charts (`getCoreCharts(this).logs.otlpEndpoint`). Core charts are constructed in order, so `logs` and `traces` come before `pocketId`, or the endpoint is a known Service name.

## Work

1. Import the prometheus-operator CRDs and add `PrometheusOperatorChart`.
2. `MetricsChart`: Prometheus, kube-state-metrics, node-exporter, and the kubelet monitor.
3. The Talos control-plane patches and `ControlPlaneMonitors`.
4. Vendor the mixin rules and dashboards. Add `PrometheusRules` and `GrafanaDashboard`.
5. `GrafanaChart` with Pocket ID sign-in. Check the OIDC-native client end to end, which closes that TODO.
6. `LogsChart`: Loki and Alloy.
7. `TracesChart`: Tempo, the Alloy OTLP pipeline, and the Grafana links between traces, logs and metrics.
8. Tracing on: Envoy Gateway, Pocket ID and Grafana. Then the Talos patches for the API server, kubelet and etcd.
9. Alertmanager and the Discord receiver. You create the `monitoring/alertmanager-discord` item.
10. Turn on the components' monitors and dashboards.
11. Docs: `docs/observability.md`.

Each step is tested on the local cluster, with `features.monitoring` turned on there.

## Alternatives considered

- **VictoriaMetrics and VictoriaLogs:** lighter, but outside the Grafana stack, and RAM isn't tight here. They're not being considered further.
- **grafana-operator** (dashboards and datasources as CRDs):
    - It would give typed constructs.
    - But chart-shipped dashboards are ConfigMaps in other namespaces, which the sidecar picks up with no extra work.
- **kube-prometheus-stack:** rejected (see the decisions).

## Open questions

None left.

## Done when

- Grafana at `grafana.<domain>` signs me in with Pocket ID.
- The cluster, node, Cilium, CNPG and Longhorn dashboards have data.
- Pod logs are searchable in Grafana.
- A request through the gateway to Pocket ID shows as one trace in Tempo, linked to its logs.
- API server spans show up in Tempo.
- A user in `grafana-editors` gets Editor in Grafana, and one in none of the groups is refused.
- A test alert reaches the receiver.
- Everything was tested locally, and the docs are written.
