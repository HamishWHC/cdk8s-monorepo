# Homelab networking: DNS, LAN and public gateways, tunnel, VPN

Repo: cdk8s-monorepo (apps/homelab, new apps/edge)
Status: proposed
Depends on: none

## Goal

- Every app has one hostname that works everywhere.
- On the LAN it resolves to a private IP.
- From outside, public apps go through a tunnel that hides my home IP. LAN-only apps say "this application is only available on the LAN or via VPN".
- A VPN reaches the LAN-only apps from outside. Its control plane keeps working when the homelab doesn't.
- Game servers (TCP and UDP) can be added later without redoing any of this.

## Decisions so far

- **HTTP goes through Cloudflare Tunnel.** `cloudflared` in the cluster only connects out, so there's no origin to protect: no open ports, no origin mTLS, no firewall of Cloudflare's IPs.
- **LAN devices resolve every app hostname, LAN-only or public, to private IPs**, from records in UniFi's DNS that external-dns manages.
- **Public DNS is a wildcard to the tunnel.** Every name resolves, so public DNS doesn't reveal which apps exist, and LAN-only names reach the "LAN or VPN only" page.
- **One Envoy, two kinds of Gateway** (`lan` and `public`), not vhosts alone (see below).
- **LoadBalancer addresses come from Cilium LB IPAM, `192.168.2.32`–`.63`** on the Homelab network (VLAN 2). The gateway has its own one-address pool (`.32`), so guests can be allowed to it alone. DNS follows the addresses from the Gateways' status.
- **The VPN is NetBird, self-hosted on a VPS**, so Pocket ID groups drive its access policies (JWT group sync), which Headscale can't do. VPN users come out in Trusted, Untrusted or Management (offered by group, chosen on the client), through routing peers on the cluster for now and a dedicated device later.
- **The VPS is a DigitalOcean Droplet in Sydney** (Basic 2 GB, about A$18.47 a month), for now.
- **It's deployed with [Alchemy](https://alchemy.run), from a new app `apps/edge`** (not cdk8s), with no clickops or manual steps. Alchemy's state is in its Cloudflare state store (`Cloudflare.state()`), since there's no DigitalOcean one.
- **Game servers come later**, on the same VPS (Pangolin or frp for raw TCP and UDP). How they're addressed depends on Gameplane, which will manage them.
- **UniFi Teleport is the fallback** when the whole homelab is down.
- **Not Cloudflare Containers:** they only take HTTP through Workers (no inbound TCP or UDP), lose their disk when idle, and sleep.
- Moving the homelab out of this monorepo is a separate plan, the next step after this one (in the TODO). The edge's scheduled deploys come with it.

## Proposal

### One Envoy, two Gateways per public app

Vhost routing alone is only safe if the tunnel forwards an explicit list of public hostnames. The LAN-only page needs the reverse, a wildcard that sends _every_ hostname from outside to us. With one listener, that wildcard would let LAN-only apps through.

So there's one Envoy fleet (the one gateway class, `mergeGateways`), with two kinds of Gateway on different ports:

| Gateway  | Port               | Who reaches it                     | Attached apps                 |
| -------- | ------------------ | ---------------------------------- | ----------------------------- |
| `lan`    | 443 (80 redirects) | LAN and VPN clients, via UniFi DNS | every app                     |
| `public` | 8443               | only `cloudflared`                 | public apps, plus a catch-all |

- **Routing:** a public app's route attaches to both Gateways, and a LAN-only app's route only to `lan`.
- **The catch-all** is a listener on `public` for `*.<domain>`, with the wildcard certificate. Its route has no hostnames, and a `directResponse` (Envoy Gateway's `HTTPRouteFilter`) returns the "LAN or VPN only" page. Envoy prefers exact hostnames, so public apps still win.
- **Only `cloudflared` can reach 8443.** Merged Gateways share one Service, so 8443 would otherwise also be open on the LAN IP. A `CiliumNetworkPolicy` on the Envoy pods allows 8443 only from `cloudflared`'s pods.
    - A Unix socket isn't an option: Envoy can listen on one, but Envoy Gateway and Gateway API don't expose it.
    - The alternative is a second, unmerged gateway class with a ClusterIP Service, at the cost of a second Envoy fleet.
- **Devices that skip UniFi's DNS** (iCloud Private Relay, DNS-over-HTTPS, Android Private DNS) still work: they reach public apps through the tunnel, and get the LAN-only page for everything else.

### The gateway's LAN address

- **Real cluster:** Cilium LB IPAM with L2 announcements.
    - The range is `192.168.2.32`–`.63` (`network.loadBalancerRange` in the config), on the Homelab network (VLAN 2, `192.168.2.0/24`, in home-network's `src/networks.ts`).
    - The gateway's pool is just `.32`, selecting the Envoy Service by label; everything else takes `.33`–`.63`.
    - One node answers ARP for each address, failing over in about 10–20 s.
    - It needs `l2announcements.enabled`, a higher `k8sClientRateLimit` (each Service holds a lease), and the right interface regex for the R730s' NICs. It doesn't work with `externalTrafficPolicy: Local`.
    - This replaces node IPAM on the real cluster, which is the TODO already in `cilium.ts`.
- **Local cluster:** keeps node IPAM, since Docker needs it.

### Changes needed in home-network

The UniFi config lives in home-network (Alchemy, with my alchemy-unifi provider). Homelab's DHCP already starts at `.64` there (home-network #1), so `.32`–`.63` is free.

1. **Guests (Untrusted) and IoT (Open) get TCP 80 and 443 to the gateway's address only.** With split DNS they'd otherwise resolve app hostnames to it and be blocked, so guests couldn't reach even Pocket ID.
    - So the gateway gets its own one-address pool: `192.168.2.32`, selecting the Envoy Service. Other LoadBalancers take the rest of the range.
    - That gives home-network a fixed address to allow, rather than the whole pool. LAN-only apps still ask for Pocket ID sign-in.
2. **DNS ownership:** per-app records belong to external-dns (they change with the apps). home-network's planned "local DNS policies" only declare static names (e.g. the NAS). The webhook's TXT ownership records keep the two apart.
3. **VPN users come out in Trusted, Untrusted or Management** (see VPN), so the firewall matrix applies to them unchanged, with no new zone. The routing peers take `.2`–`.5` on those networks, outside DHCP. If those must be recorded somewhere, it's home-network's docs.

### DNS

- **LAN:** external-dns 0.24 (chart 1.24) in its own chart, on the real cluster only (`dns.enable`), with the [UniFi webhook](https://github.com/home-operations/external-dns-unifi-webhook) 0.11 as a sidecar.
    - It reads routes on `lan` Gateways (`--gateway-label-filter`), which means every app, and writes an A record per hostname, pointing at the address in the Gateway's status.
    - UniFi (dnsmasq) can't do wildcards, so every hostname gets its own record, which external-dns does anyway.
    - It authenticates with a UniFi API key, from the 1Password item `unifi-api-key`. It needs UniFi Network ≥ 9 and is tested on 10.x: check my console's version.
- **Public:** a proxied wildcard CNAME `*.<domain>` to the tunnel (`<tunnel ID>.cfargotunnel.com`), plus records for the VPS (`netbird.<domain>`). It's static, so no external-dns instance is needed for Cloudflare. It's created by the edge app with Alchemy's Cloudflare provider, or by the homelab's tunnel chart (see Work).
- **Pods** resolve app hostnames through the node's resolver, which is UniFi, so they get the LAN IP, and Cilium handles it in-cluster. Nothing else is needed (the k3s-only `coredns-custom` trick doesn't apply).
- **Local clusters** keep their `*.k3d.hamishwhc.com` → 127.0.0.1 names, with external-dns off.

### HTTP edge: Cloudflare Tunnel

- **`cloudflared` runs in the cluster**, in its own chart (`cloudflare-tunnel`), with two replicas.
    - It uses a locally managed config (a ConfigMap): `*.<domain>` → `https://<envoy service>:8443`, with `originServerName` so TLS verifies against the wildcard certificate.
    - Its credentials come from 1Password.
- **The tunnel itself** (its ID and credentials) is created by the edge app through Cloudflare's API, and the credentials are pushed to 1Password, so there's no dashboard step.
- **Limits:**
    - Video is against Cloudflare's terms on the free plan, so Jellyfin is used over the VPN.
    - Uploads may be limited to 100 MB per request (unverified).
    - Cloudflare sees the plaintext, as with any proxy.
- **Which apps are public:** Pocket ID (so sign-in works from outside) and nothing else for now. Grafana, Longhorn, Hubble and the debug app stay LAN-only.

### VPN: NetBird on the VPS

- **The control plane** runs on the VPS: management, signal, relay and STUN in one, with its embedded identity provider in front of Pocket ID.
- **Groups come from Pocket ID:** JWT group sync reads the `groups` claim on each login, creates matching NetBird groups, and access policies refer to them. A group change applies at the user's next login.
- **VPN users come out in Trusted, Untrusted or Management**, so UniFi's firewall treats them like devices on those networks:
    - **One routing peer per VLAN.** A routing peer masquerades, so traffic it forwards comes from its own address, in its own VLAN.
    - **Each peer has a route for the home networks** (`192.168.0.0/16`). The routes overlap, so a client uses one at a time.
    - **Distribution groups decide which routes a user's devices get:** I get Trusted and Management, and friends get Untrusted only.
    - **I choose between mine** with NetBird's route selection (client ≥ 0.27.4): `netbird routes select <route>`, or the checkboxes in the tray app. Selecting one turns off the overlapping others. Trusted is the default.
    - **DNS:** NetBird's nameserver groups send the homelab's domain to the UniFi gateway, so VPN users get the same split DNS as the LAN.
- **Where the routing peers run: on the cluster for now, a dedicated device later** (TODO).
    - **Talos:** a `VLANConfig` per VLAN (Trusted 10, Untrusted 11, Management 1) on each node's NIC, with no address. The node itself isn't on those networks; the link only carries the pods' traffic. The servers' switch ports carry those VLANs tagged, with Homelab untagged.
    - **Pods:** each peer is a NetBird container with a second interface from **Multus** (a macvlan on that VLAN's link).
        - It has a fixed address in `.2`–`.5`, below every network's DHCP range.
        - Its route for `192.168.0.0/16` goes out that interface. Its default route stays on Cilium, so it reaches the VPS through the cluster.
        - Cilium needs `cni.exclusive: false` to coexist with Multus.
    - **Risks:** the servers' ports reach my own and guests' networks, so a compromised node could join them. The peers die with Kubernetes, and then Teleport is the fallback. Both go away with the dedicated device.
    - **Later:** a Raspberry Pi (or the NAS) on a trunk port runs the same peers in containers, and survives the homelab being down.
- **With Pocket ID down,** logged-in devices keep working until their login expires.
    - Login expiry is set long (e.g. 180 days).
    - The routing peers use setup keys, not Pocket ID, and don't expire.
    - Whether NetBird's embedded identity provider can keep a local account as a way in when Pocket ID is down: to verify.

### The edge VPS: `apps/edge`

The VPS should be in Sydney: Singapore (Hetzner's nearest) adds about 92 ms to every game packet, costs more, and includes less traffic. Prices are monthly, excluding GST, at 1 USD = A$1.54 and 1 EUR = A$1.64 (30 Dec 2026).

| Provider         | Location  | Plan          | vCPU / RAM | A$/month, with a static IPv4                  | Included traffic                  | Overage  | Alchemy                                  |
| ---------------- | --------- | ------------- | ---------- | --------------------------------------------- | --------------------------------- | -------- | ---------------------------------------- |
| **DigitalOcean** | SYD1      | Basic 2 GB    | 1 / 2 GB   | **18.47** (reserved IP free while assigned)   | 2 TB                              | A$15/TB  | **Yes** (Droplet, reserved IP, firewall) |
| DigitalOcean     | SYD1      | Basic 2 vCPU  | 2 / 2 GB   | 27.71                                         | (unverified)                      | A$15/TB  | Yes                                      |
| BinaryLane       | Sydney    | Standard 2 GB | 1 / 2 GB   | 9.80 (one IPv4 included; portability unknown) | 2 TB                              | A$10/TB  | No                                       |
| Vultr            | Sydney    | vc2-1c-2gb    | 1 / 2 GB   | 20.01 (with a reserved IP)                    | 2 TB                              | A$15/TB  | No                                       |
| Linode           | Sydney    | 2 GB          | 1 / 2 GB   | 26.11 (with a reserved IP)                    | 2 TB                              | A$8/TB   | No                                       |
| OVH              | Sydney    | VPS-1         | 2 / 4 GB   | about 8.00                                    | 500 GB, then throttled to 10 Mbps | —        | No                                       |
| Hetzner          | Singapore | CPX12         | 1 / 2 GB   | 26.16–26.97                                   | 0.5 TB                            | A$12/TB  | Yes                                      |
| AWS EC2          | Sydney    | t4g.small     | 2 / 2 GB   | about 30.8 (with IPv4 and an 8 GB disk)       | 100 GB                            | A$175/TB | Partly (no Elastic IP association)       |

- **Chosen: DigitalOcean SYD1, Basic 2 GB, about A$18.47**, at least for now. Alchemy supports everything needed (Droplets, volumes, reserved IPs, firewalls), including a reserved IP that survives the Droplet being replaced, and the traffic allowance suits relaying.
    - BinaryLane is half the price and Australian, but needs a custom Alchemy provider (Alchemy supports them: `reconcile`, `delete` and `list` over its REST API), and IP portability is unknown.
    - OVH's 500 GB cap rules it out for game relaying.
- **Resources:**
    - A Droplet, a reserved IP, and a firewall allowing TCP 80 and 443 and NetBird's UDP ports (3478 and the relay), and later game ports.
    - A block-storage volume for NetBird's database, so a replaced Droplet keeps it.
- **Software, with no SSH:** the Droplet is never logged in to or changed after boot.
    - Its cloud-init (`userData`, rendered in TypeScript) installs Docker, mounts the volume, writes the compose and config files, and starts NetBird.
    - Any change to it replaces the Droplet, which Alchemy does. The reserved IP moves across and the volume reattaches, so a change costs a minute or two of VPN control-plane downtime. Connected peers keep their tunnels meanwhile.
    - NetBird's own settings (the Pocket ID connection, group sync, policies, routes, nameservers, setup keys) go through its management API over HTTPS, from Alchemy custom resources.
- **No clickops:** the Cloudflare tunnel and DNS records come through Cloudflare's API, and setup keys and the tunnel's credentials are pushed to 1Password.
- **Secrets:**
    - The DigitalOcean and Cloudflare tokens come from 1Password through secretspec, like the homelab.
    - The VPS's own secrets (NetBird's datastore encryption key, its relay secret, its Pocket ID client secret) shouldn't sit in `userData`, which DigitalOcean's API and metadata service show to anyone with the account or a foothold on the box. Instead, cloud-init has a 1Password service-account token that can only read an `edge` vault, and fetches the rest at boot.
    - What the cluster needs (the tunnel's credentials, the routing peers' setup keys) is pushed to 1Password for ESO.
- **Alchemy state** goes in `Cloudflare.state()`, not in the repo. Alchemy has no DigitalOcean state store.

### Keeping the VPS patched and secure

- **Rebuilt, not patched in place:**
    - `replaceAfter: "30 days"` rebuilds the Droplet on DigitalOcean's current Ubuntu LTS image at the first `alchemy deploy` after it's 30 days old. Alchemy isn't a controller, so nothing happens without a deploy.
    - Once the homelab and edge apps are in their own repo (the next step after this plan), a scheduled GitHub Actions workflow runs `alchemy deploy`, so the rebuild happens without me. Until then, I deploy by hand.
    - A Prometheus alert fires when the Droplet has been up for more than 35 days (node-exporter's boot time), in case the scheduled deploy stops working.
    - DigitalOcean refreshes its base images only now and then, so a new Droplet can start weeks of updates behind. cloud-init upgrades every package and reboots if needed (`package_update`, `package_upgrade`, `package_reboot_if_required`) before NetBird starts. NetBird runs from a systemd unit, so it comes up after that reboot without cloud-init.
    - Between rebuilds, `unattended-upgrades` installs security updates daily and reboots at 4 am when a kernel or libc update needs it.
    - Major OS upgrades are an image change in code (e.g. the next LTS), which also replaces the Droplet.
- **Containers pinned and updated by PR:**
    - NetBird's images are pinned by version and digest in `apps/edge`.
    - Renovate opens PRs for new versions, here and for the homelab's charts and images. The repo has no Renovate yet, so that's its own small step.
    - Merging and running `alchemy deploy` rolls them out, which replaces the Droplet.
    - Deploys are manual from my machine until the move to the new repo. After that, GitHub Actions deploys on a schedule, with the edge's credentials (the 1Password service-account token, the Cloudflare and DigitalOcean tokens) as repo secrets. That's the edge's only, never the homelab's.
- **Attack surface:**
    - DigitalOcean's Cloud Firewall allows only TCP 443 and 80 (NetBird's management, signal and dashboard, and ACME) and NetBird's UDP ports (3478 for STUN, and the relay). Nothing else, including SSH.
    - `sshd` is disabled. Break-glass is DigitalOcean's web console with a root password from 1Password, or simply replacing the Droplet.
    - Docker publishes only those ports. Containers run as non-root where NetBird's images allow, with read-only root filesystems where possible.
    - `netbird.<domain>` is DNS-only, not proxied: NetBird's gRPC and UDP don't go through Cloudflare's proxy.
- **Knowing when something's wrong:**
    - **Metrics over NetBird.**
        - The VPS is a NetBird peer itself (a client container, tagged `edge`), and runs node-exporter. NetBird's management and signal metrics endpoints stay off the public interface, so they're only reachable over WireGuard. The Cloud Firewall needs no new ports.
        - Prometheus gets a NetBird sidecar (prometheus-operator's `containers` on the `Prometheus` resource), so only the Prometheus pod has a route to NetBird addresses. Its setup key is reusable and makes ephemeral peers, from the edge app via 1Password.
        - A NetBird policy lets the `monitoring` group reach `edge` on the metrics ports only.
        - A `ScrapeConfig` scrapes the VPS's NetBird address. If the VPS or its NetBird breaks, `TargetDown` fires.
        - Logs could come later the same way, to Loki.
    - The homelab's Prometheus also probes NetBird's public endpoints from outside (blackbox exporter, already in the TODO) and alerts to Discord.
    - DigitalOcean's uptime checks (Alchemy supports them) cover the homelab itself being down.
- **Backups:** volume snapshots, weekly, from Alchemy. Also NetBird's database to the NAS's S3 once it exists (on the NAS list).

### Later: game servers

- **The relay** is on the same VPS: Pangolin's raw resources, or frp, forwarding TCP and UDP to the cluster through an outbound connector, so still no ports open at home.
- **Addressing** depends on how Gameplane exposes servers:
    - mc-router can put several Minecraft servers on one port, by hostname.
    - SRV records work for games that support them.
    - Otherwise each server gets its own port, or the VPS gets extra IPs.
- **Gateway API** TCPRoutes and UDPRoutes need Gateway API ≥ v1.6 (the repo has v1.4.0), so Envoy Gateway gets upgraded too (v1.6.0 now, v1.10.1 current).

### Construct tree

```text
RootConstruct ("default")
├─ system: SystemChartsConstruct ("sys")
│  ├─ cilium: CiliumChart                          // real cluster: LB IPAM and L2 announcements
│  │  ├─ gatewayPool: CiliumLoadBalancerIPPool ("gateway-pool")   // .32, the Envoy Service only
│  │  ├─ lbPool: CiliumLoadBalancerIPPool ("lb-pool")   // .33–.63, everything else
│  │  └─ l2Policy: CiliumL2AnnouncementPolicy ("l2-announcements")
│  ├─ envoyGateway: EnvoyGatewayChart
│  │  ├─ gatewayClass: EnvoyGatewayClass ("gateway-class")
│  │  ├─ publicPortPolicy: CiliumNetworkPolicy ("public-port")   // 8443 only from cloudflared
│  │  └─ lanOnly: LANOnlyFallback ("lan-only")    // public catch-all, a custom construct over:
│  │     ├─ gateway: Gateway ("gateway")           //   *.<domain> on 8443, wildcard certificate
│  │     ├─ page: HTTPRouteFilter ("page")         //   directResponse, the "LAN or VPN only" page
│  │     └─ route: HttpRoute ("route")             //   no hostnames, ExtensionRef → page
│  ├─ externalDNS: ExternalDNSChart ("external-dns")   [ns external-dns, real cluster only]
│  │  ├─ unifiApiKey: SharedSecret ("unifi-api-key")
│  │  └─ unifi: HelmRelease ("unifi")              // webhook sidecar; lan Gateways → their address
│  └─ cloudflareTunnel: CloudflareTunnelChart ("cloudflare-tunnel")   [ns cloudflare-tunnel, real cluster only]
│     ├─ credentials: SharedSecret ("tunnel")      // from the edge app, via 1Password
│     ├─ config: ConfigMap ("config")              // *.<domain> → public:8443
│     └─ cloudflared: Deployment ("cloudflared")
└─ (apps) HTTPGateway (changed)
   ├─ props: hostnames, access: "lan" | "public" (default "lan")
   ├─ lan: Gateway ("lan")                         // 80 and 443, as today's Gateway
   ├─ public?: Gateway ("public")                  // 8443, only with access: "public"
   └─ refs.http / refs.https                       // span both, so routes attach to both
```

For the VPN's routing peers (on the cluster for now):

```text
├─ system: SystemChartsConstruct ("sys")
│  └─ multus: MultusChart ("multus")               // Multus and the macvlan plugin; Cilium cni.exclusive: false
└─ core: CoreChartsConstruct ("core")
   ├─ metrics: MetricsChart                        // existing
   │  ├─ prometheus: Prometheus                    // + a NetBird sidecar (overlay), real cluster only
   │  └─ edge: ScrapeConfig ("edge")               // the VPS over NetBird: node-exporter, NetBird
   └─ vpn: VPNChart ("vpn")                        [ns netbird, real cluster only]
      ├─ trusted: NetBirdRoutingPeer ("trusted")   // custom construct over:
      │  ├─ attachment: NetworkAttachmentDefinition ("attachment")   // macvlan on the VLAN 10 link, .2
      │  ├─ setupKey: SharedSecret ("setup-key")   //   from the edge app, via 1Password
      │  └─ deployment: Deployment ("peer")        //   NetBird, route 192.168.0.0/16 via the attachment
      ├─ untrusted: NetBirdRoutingPeer ("untrusted")   // VLAN 11
      └─ management: NetBirdRoutingPeer ("management") // VLAN 1
```

The VLAN links are `VLANConfig` documents in `talos/patches/metal.yaml`.

The edge app (Alchemy, not cdk8s):

```text
Stack ("edge")
├─ ip: DigitalOcean.ReservedIp                     // survives the Droplet being replaced
├─ droplet: DigitalOcean.Droplet                   // cloud-init: Docker, the volume, NetBird; replaceAfter 30 days
├─ volume: block storage                           // NetBird's state
├─ firewall: DigitalOcean.Firewall
├─ tunnel: Cloudflare tunnel                       // credentials → 1Password
├─ dns: Cloudflare records                         // *.<domain> → tunnel, netbird.<domain> → ip
├─ snapshots: volume snapshot schedule
├─ uptime: DigitalOcean uptime checks
└─ netbird: NetBird settings                       // management API: IdP, groups, policies, routes, setup keys → 1Password
```

## Work

1. **Verify:**
    - my UniFi Network version (≥ 9, tested on 10.x);
    - Alchemy's Cloudflare provider (tunnels, records);
    - NetBird's headless setup through its API, and a local fallback account.
2. **home-network:** guests and IoT (Open) to `192.168.2.32` on TCP 80 and 443. That's your live network: you deploy it.
3. **`HTTPGateway` `access`,** the `lan` and `public` Gateways, the LAN-only catch-all and the 8443 policy. Tested locally.
4. **Cilium LB IPAM and L2 announcements** on the real cluster. Node IPAM stays locally.
5. **external-dns with UniFi.** You create `unifi-api-key`.
6. **`apps/edge`:** Alchemy, the Cloudflare tunnel and DNS records. Then the `cloudflared` chart in the homelab. Pocket ID goes public.
7. **`apps/edge`:** the DigitalOcean Droplet and NetBird.
8. **Edge metrics:** the VPS as an `edge` peer with node-exporter, the Prometheus sidecar, the policy and the `ScrapeConfig`, and the "deploy the edge" alert.
9. **The routing peers:** Talos VLAN links, Multus, `VPNChart`, and NetBird's routes, distribution groups and nameservers (from the edge app). The switch ports for the servers need the VLANs tagged (home-network or the UniFi UI, since port assignments are managed in the UI).
10. **Docs:** `docs/networking.md` and the edge app's README. Then delete this plan.

- Steps 6–7 create real resources, and step 7 is billed: you run `alchemy deploy` (or I do, when you say so).
- Steps 4, 5, 6's chart, 8 and 9 only show on the real cluster: you apply them (`just talos-apply`, `just deploy`) when the servers are up.

## Alternatives considered

- **One Gateway with vhosts only:** safe only with an explicit tunnel allowlist, and then the LAN-only page can't exist.
- **Pangolin on a VPS for HTTP too,** behind Cloudflare's proxy: it needs origin mTLS and a firewall limited to Cloudflare's IPs. The tunnel has no origin to protect.
- **Headscale:** mature clients, but Pocket ID groups can't be used in its ACLs.
- **Pangolin's clients as the VPN:** they map Pocket ID claims to roles, but are young.
- **Tailscale (SaaS):** not self-hosted.
- **Cloudflare Containers:** HTTP only, through Workers, with no persistent disk.
- **A Cloudflare Gateway API controller** (pl4nty/cloudflare-kubernetes-gateway): it would replace Envoy for public traffic, and it leaves DNS records behind.
- **Hetzner:** no Sydney location. Singapore is about 92 ms away, dearer, and includes only 0.5 TB.
- **AWS EC2:** A$175/TB outbound, and Alchemy can't associate an Elastic IP yet.
- **Tailscale on the UniFi gateway:** unofficial, userspace-only and slow. Teleport covers that role.

## Open questions

None left. The dedicated routing-peer device (Pi or NAS) is for later.

## Done when

- A LAN device resolves every app hostname to the gateway's LAN address, with records managed by external-dns in UniFi.
- From outside, Pocket ID works through the tunnel, and Grafana shows the "LAN or VPN only" page.
- The VPN reaches Grafana from outside, coming out in Trusted (or Management, when I select it) for me and Untrusted for a test friend, with access from Pocket ID groups. Its control plane keeps running with the cluster off.
- Tested locally where possible, and the docs are written.
