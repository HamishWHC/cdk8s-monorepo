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
- [ ] Backups and NAS storage: see "Once the NAS is ready"
- [ ] external-dns: UniFi (internal names) and Cloudflare (public names) (plans/homelab-networking.md)
- [ ] LAN and public gateways, with a "LAN or VPN only" page (plans/homelab-networking.md)
- [ ] Allow-list network policies for every pod, ingress first (plans/homelab-network-policies.md)
- [ ] In-cluster registry to push locally built images to, and a pull-through cache (deciding: Zot or similar)
- [ ] GPU worker (the old gaming PC, GTX 1080): Talos worker, node-feature-discovery, NVIDIA device plugin. Pascal needs the proprietary 580 LTS driver: the `nonfree-kmod-nvidia-lts` and `nvidia-container-toolkit-lts` extensions, not the open modules
- [x] Identity: Pocket ID, `OIDCClient` and `SSOGate` (docs/identity.md)
- [ ] Dev/staging clusters (deciding)
- [ ] Renovate: PRs for chart, image and Talos versions, and the edge VPS's images
- [ ] Move the homelab (and the edge app) out of this monorepo into its own repo (plan to write; next after networking), with a scheduled GitHub Actions `alchemy deploy` for the edge

## Once the NAS is ready

Everything that waits on the NAS (its S3 server and NFS shares), in rough order:

- [ ] The NAS's S3 server, with buckets for backups and for the observability stack
- [ ] CNPG backups: built already. Create the `barman-cloud-s3` item and add `backups.s3` to the config (docs/postgres.md)
- [ ] Longhorn backups to the NAS (a backup target and recurring jobs)
- [ ] Scheduled etcd snapshots, copied off the cluster
- [ ] Loki: chunks to S3 instead of the Longhorn volume, then longer retention
- [ ] Tempo: blocks to S3 instead of the Longhorn volume, then longer retention
- [ ] Long-term metrics: Mimir on S3, with Prometheus remote-writing to it and keeping a short local window
- [ ] Synology CSI, so apps can use NAS volumes
- [ ] Media share over NFS for Jellyfin and the *arr stack (see Apps)

## Observability

- [x] Grafana stack: Prometheus, Loki, Tempo, Grafana, alerting to Discord (docs/observability.md)
- [ ] Latency and uptime probes into Grafana (blackbox exporter), in place of smokeping
- [ ] API server traces, once Talos can give it a tracing config file ([siderolabs/talos#15387](https://github.com/siderolabs/talos/issues/15387))

## Networking

- [ ] VPN: subnet router and exit node (deciding: plans/homelab-networking.md)
- [ ] Public edge tunnel and reverse-shell receiver (deciding: plans/homelab-networking.md)
- [ ] Move the VPN routing peers off the cluster to a dedicated device (Raspberry Pi or the NAS), so the VPN survives the homelab being down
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
