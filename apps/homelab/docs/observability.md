# Observability

Metrics, logs, traces and alerts for my cluster, all viewed in one Grafana. Everything is in the `monitoring` namespace and comes with `features.monitoring`, which is on in prod and on local clusters. Storage is on Longhorn for now. What moves to the NAS is in the TODO, under "Once the NAS is ready".

| What    | Runs                                 | Kept    | Code                                                             |
| ------- | ------------------------------------ | ------- | ---------------------------------------------------------------- |
| Metrics | Prometheus, from prometheus-operator | 30 days | `charts/system/prometheus-operator.ts`, `charts/core/metrics.ts` |
| Alerts  | Alertmanager, to Discord             |         | `constructs/alertmanager.ts`                                     |
| Logs    | Loki (single binary), fed by Alloy   | 14 days | `charts/core/logs.ts`                                            |
| Traces  | Tempo, fed by Alloy                  | 7 days  | `charts/core/traces.ts`                                          |
| UI      | Grafana, signed in to with Pocket ID |         | `charts/core/grafana.ts`                                         |

There's no kube-prometheus-stack: each piece is installed on its own, and the parts of kube-prometheus that are useful (rules and some dashboards) are included from its rendered manifests.

## Grafana

At `grafana.<main domain>`. Sign-in is Pocket ID only (an `OIDCClient`; see [identity.md](identity.md)).

- **Roles come from groups:** `grafana-viewers`, `grafana-editors` and `grafana-admins` give Viewer, Editor and Admin, and the highest wins. Pocket ID `admins` are Grafana server admins. Anyone in none of them is refused. Membership is set in Pocket ID's UI.
- **State** (users, preferences, dashboards made in the UI) is in Postgres (a `PostgresCluster`), so Grafana has no volume.
- **Dashboards:**
    - The sidecar loads every ConfigMap labelled `grafana_dashboard`, in any namespace, into the folder in its `grafana_folder` annotation. That's how Cilium, CloudNativePG, ESO and Loki ship theirs, and kube-prometheus's for Prometheus, Alertmanager, Grafana and the control plane (`kubePrometheusDashboards` in `utils/kube-prometheus.ts`).
    - For components that ship none, Grafana downloads them when it starts (`DASHBOARDS` in `grafana.ts`): dotdc's Kubernetes views and Node Exporter Full from grafana.com, cert-manager and Longhorn from grafana.com, and Flux's and Envoy Gateway's own from their repos.
    - Dashboards aren't vendored: the big ones would overflow kapp's annotation.
- **Datasources** link to each other: Loki log lines with a trace ID open the trace in Tempo; Tempo spans open their pod's logs and their span metrics; Prometheus exemplars (Hubble's HTTP metrics, Tempo's span metrics) open traces.
- Grafana traces its own requests and queries.

## Metrics

- **prometheus-operator** comes from its release's `bundle.yaml`, since it has no maintained chart of its own. Its CRDs come from the `prometheus-operator-crds` chart: they're too big for kapp. Charts that create monitors wait for that release (their `monitoringCRDs` prop), and kapp applies `monitoring.coreos.com` resources after it (`orderAfterReleases`).
- **One Prometheus** (the `Prometheus` construct) selects every `ServiceMonitor`, `PodMonitor`, `ScrapeConfig` and `PrometheusRule` in every namespace. It accepts remote writes (for Tempo) and stores exemplars.
- **What's scraped:**
    - kube-state-metrics and node-exporter, each from its own chart.
    - The kubelet (its own metrics, cAdvisor, probes, resource usage), through the `kube-system/kubelet` Service the operator keeps up to date.
    - The control plane (`ControlPlaneMonitors`): the API server, etcd, the controller manager and the scheduler. On the real cluster this needs the metrics settings in `talos/patches/controlplane.yaml` applied (`just talos-apply`).
    - Prometheus, Alertmanager and the operator themselves.
    - Cilium, Hubble, cert-manager, CloudNativePG (the operator, and each `PostgresCluster`'s instances and pooler), ESO, Reloader, Longhorn, Flux, Envoy Gateway (the controller and every Envoy), Pocket ID, Grafana, Loki, Alloy and Tempo.
- **Rules:** kube-prometheus's alerts and recording rules (`kubePrometheusRules`), for Kubernetes, kube-state-metrics, node-exporter, Prometheus, Alertmanager and the operator, plus general ones like `Watchdog` and `TargetDown`. They select targets by `job`, so the jobs are named as kube-prometheus names them, or renamed in the rules (e.g. `prometheus-k8s` to `prometheus`).

To monitor something new, turn on its chart's ServiceMonitor or PodMonitor if it has one (with `dependsOn` on the CRDs release), or add a `PodMonitor`/`ServiceMonitor` next to it, gated on `features.monitoring`.

A Service that selects pods kapp didn't create (e.g. the control plane's static pods) needs the annotation `kapp.k14s.io/disable-default-label-scoping-rules: ""`, or kapp adds its app label to the selector and the Service gets no endpoints.

## Logs

- **Loki** runs as a single binary with filesystem storage, and retention is done by its compactor.
- **Alloy** runs on every node and tails `/var/log/pods`, labelling lines with `namespace`, `pod`, `container`, `node` and `app`. It keeps its read positions on the node (`/var/lib/alloy`), so a restart doesn't send everything again.

## Traces

- **Tempo** runs as a single binary. Its metrics generator writes service graphs and span metrics to Prometheus.
- **Alloy is the OTLP endpoint for everything**, never Tempo directly. It adds Kubernetes attributes (namespace, pod, workload, node) before forwarding.
    - From pods: `alloy.monitoring.svc`, gRPC on 4317 and HTTP on 4318 (`LogsChart.otlpGrpcAddress` and `otlpHttpEndpoint`).
    - From the host network (Talos's own processes): `10.96.0.43:4317` (`NODE_OTLP_IP`). That's a fixed ClusterIP that Cilium's socket load balancing handles on the host too. It sends to the node's own Alloy.
    - Envoy needs `appProtocol: kubernetes.io/h2c` on that port to speak gRPC, and a `ReferenceGrant` to use a Service in another namespace (`LogsChart.otlpServiceRefFrom`).
- **What's traced:**
    - Every request through the gateway (`EnvoyGatewayClass.traceTo`), at 100%. The trace context goes on to the app.
    - Pocket ID (`PocketIDChart.enableTelemetry`), with its database queries.
    - Grafana.
    - etcd and the kubelets, at 1%, set in `talos/patches/controlplane.yaml` (`just talos-apply` on the real cluster).
- **Not traced:**
    - The API server. Its tracing needs a config file on the host, which only the deprecated `.cluster.apiServer` section can mount, at the cost of Talos's authentication document. Waiting on [siderolabs/talos#15387](https://github.com/siderolabs/talos/issues/15387).
    - The observability stack itself.
    - Components that don't emit traces (Cilium, CloudNativePG, Longhorn, Flux, cert-manager, ESO, Reloader).

## Alerts

- **Alertmanager** (the `Alertmanager` construct) gets every alert from Prometheus. Grafana's alerting isn't used.
- **Everything goes to Discord**, grouped by namespace and alert name. The webhook URL is in the 1Password item `monitoring/alertmanager-discord`, field `webhookUrl`. Local clusters don't read it, so their alerts go nowhere.
- `Watchdog` (always firing, to show alerting works) and `InfoInhibitor` are never sent. Info alerts are muted while something in the same namespace is warning or worse.
