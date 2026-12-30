# The Homelab TODOs

Ticked means implemented in the IaC; nothing is deployed until the servers are installed. Items marked
"(deciding)" have an open choice; plans for agreed work go in `plans/`.

## Platform

- [x] Cilium (node IPAM for now; LB IPAM with L2 announcements later)
- [x] cert-manager
- [x] Envoy Gateway
- [x] OpenEBS LocalPV hostpath
- [x] CloudNativePG
- [x] Longhorn (on each node's second SSD)
- [x] Secrets: External Secrets Operator + 1Password (`plans/homelab-secrets.md`)
- [x] Reloader
- [ ] Backups, once the NAS is ready: Longhorn's own backups to the NAS, scheduled etcd snapshots off the cluster. CNPG backups are built: set up the NAS's S3 server, create the `barman-cloud-s3` item and add `backups.s3` to the config (docs/postgres.md)
- [ ] Synology CSI, so apps can use NAS volumes
- [ ] external-dns: UniFi (internal names) and Cloudflare (public names)
- [ ] In-cluster registry to push locally built images to, and a pull-through cache (deciding: Zot or similar)
- [ ] GPU worker (the old gaming PC, GTX 1080): Talos worker, node-feature-discovery, NVIDIA device plugin. Pascal needs the proprietary 580 LTS driver: the `nonfree-kmod-nvidia-lts` and `nvidia-container-toolkit-lts` extensions, not the open modules
- [x] Identity: Pocket ID, `OIDCClient` and `SSOGate` (docs/identity.md)
- [ ] Sign in to the first OIDC-native app with an `OIDCClient` (docs/identity.md). `SSOGate` is tested; a direct client isn't yet.
- [ ] Dev/staging clusters (deciding)

## Observability

- [ ] Grafana stack: metrics, Loki, Tempo, Grafana, alerting (deciding: Prometheus or Mimir, and how to avoid kube-prometheus-stack; then PodMonitors for CNPG clusters)
- [ ] Latency and uptime probes into Grafana (blackbox exporter), in place of smokeping

## Networking

- [ ] Tailscale subnet router and exit node (deciding: Tailscale, Headscale or NetBird)
- [ ] Tunnelling and reverse-shell receiver (deciding: frp, Pangolin, Cloudflare Tunnel)
- [ ] DNS filtering, to replace NextDNS (deciding: AdGuard Home or Blocky)

## VMs

- [ ] KubeVirt (`plans/homelab-vms.md`)
- [ ] Home Assistant OS VM
- [ ] NixOS VM running a T3 Code server, configured from my NixOS config
- [ ] A UI for ad-hoc VMs and networks (deciding: kubevirt-manager, Headlamp's KubeVirt plugin)
- [ ] dn42: VMs I set up by hand, to learn; not cluster resources

## Apps

- [ ] Paperless-ngx
- [ ] Actual Budget (check alternatives first)
- [ ] Jellyfin + *arr stack (deciding how much). Media on one NAS share mounted by static NFS at `/data` in every app, for hardlinks
- [ ] Game servers: Minecraft and Factorio at least (deciding: pilot Gameplane; fallback is cdk8s constructs over itzg/minecraft-server and factoriotools)
- [ ] GitHub Actions runners for my repos (Actions Runner Controller)

## Later, maybe

- [ ] Local LLMs (Ollama + Open WebUI), once there's a better GPU
- [ ] Immich (photos are in iCloud already)
- [ ] Navidrome / music
- [ ] My own projects' deployments, case by case
- [ ] Secret Template resource and UI
