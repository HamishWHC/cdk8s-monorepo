# Homelab networking: DNS, LAN and public gateways, tunnel, VPN

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: none

## Goal

- Every app has one hostname that works everywhere.
- On the LAN it resolves to a private IP.
- From outside, public apps go through a tunnel that hides my home IP. LAN-only apps say "this application is only available on the LAN or via VPN".
- A VPN reaches the LAN-only apps from outside. It keeps working when the homelab doesn't.
- Game servers (Minecraft over TCP, Factorio over UDP) can be added later without redoing any of this.

## Decisions so far

- **Public access goes through a tunnel**, with no ports opened at home. Cloudflare was the first idea, but game servers will need raw TCP and UDP later (see "Public edge").
- **LAN devices resolve every app hostname, LAN-only or public, to private IPs**, from records in UniFi's DNS that external-dns manages.
- **Public DNS points at the public edge.**
- **LAN-only apps show a "LAN or VPN only" page** to anyone who reaches them from outside.
- **VPN: self-hosted is preferred, but it must survive the homelab being down.** UniFi Teleport is the fallback either way.
- **The old internal ClusterIP gateway is gone** (commit 7d79705). This plan replaces it.
- **Public edge: Pangolin on a small VPS**, rather than Cloudflare Tunnel, because game servers need public TCP and UDP.
- **The VPS is deployed with [Alchemy](https://alchemy.run), with no clickops or manual steps**, from a separate app in the monorepo (not cdk8s).
- **VPN: Headscale on the same VPS.**
- Moving the homelab out of this monorepo is a separate plan, for later.

## Proposal

### One Envoy, two Gateways per public app

To answer "two gateways or vhosts?": vhost routing alone is only safe if the tunnel forwards an explicit list of public hostnames. The LAN-only page needs the reverse, a wildcard that sends _every_ hostname from outside to us. With one listener, a wildcard would let LAN-only apps through.

So there's still one Envoy fleet (the one gateway class, `mergeGateways`), with two kinds of Gateway on different ports:

| Gateway  | Port               | Who reaches it                     | Attached apps                 |
| -------- | ------------------ | ---------------------------------- | ----------------------------- |
| `lan`    | 443 (80 redirects) | LAN and VPN clients, via UniFi DNS | every app                     |
| `public` | 8443               | only the tunnel connector          | public apps, plus a catch-all |

- **Routing:** a public app's route attaches to both Gateways, and a LAN-only app's route only to `lan`. The tunnel only ever targets port 8443, so a LAN-only hostname arriving from outside can only hit the catch-all.
- **The catch-all** is a listener on `public` for `*.<domain>`, with the wildcard certificate. Its route has no hostnames, and a `directResponse` (Envoy Gateway's `HTTPRouteFilter`) returns the "LAN or VPN only" page. Envoy prefers exact hostnames, so public apps still win.
- **Devices that skip UniFi's DNS** (iCloud Private Relay, DNS-over-HTTPS, Android Private DNS) still work: they reach public apps through the tunnel, and get the LAN-only page for everything else.
- **Separate Envoy fleets aren't needed.** They'd only be needed for a separate IP per Gateway, which nothing here requires.

### A LAN address for the gateway

- **Real cluster:** Cilium LB IPAM with L2 announcements. A one-address pool on the Homelab network, e.g. `192.168.2.20`, goes to the Envoy Service, and one node answers ARP for it, failing over in about 10–20 s.
    - This replaces node IPAM there, which is the TODO already in `cilium.ts`.
    - It needs `l2announcements.enabled`, a higher `k8sClientRateLimit`, and the right interface regex for the R730s' NICs.
- **Local cluster:** keeps node IPAM, since Docker needs it.
- The address goes in the config: `network.gatewayIP`.

### DNS: UniFi from external-dns, Cloudflare from the edge app

- **LAN:** external-dns 0.24 (chart 1.24) in its own chart, on the real cluster only (`dns.enable`), with the [UniFi webhook](https://github.com/home-operations/external-dns-unifi-webhook) 0.11 as a sidecar.
    - It reads routes on `lan` Gateways (`--gateway-label-filter`), which means every app, and writes an A record per hostname, pointing at the gateway's LAN IP (from the Gateway's status).
    - UniFi can't do wildcards, so every hostname gets its own record, which external-dns does anyway.
    - It authenticates with a UniFi API key, from the 1Password item `unifi-api-key`. It needs UniFi Network ≥ 9 and is tested on 10.x: check my console's version.
- **Public:** a static wildcard `*.<domain>` to the VPS, managed by the edge app (below). No external-dns instance is needed there.
- **Pods** resolve app hostnames through the node's resolver, which is UniFi, so they get the LAN IP, and Cilium handles it in-cluster. Nothing else is needed (the k3s-only `coredns-custom` trick doesn't apply).
- **Local clusters** keep their `*.k3d.hamishwhc.com` → 127.0.0.1 names, with external-dns off.

### Public edge: Pangolin on a VPS

Cloudflare Tunnel was ruled out:

- It can't serve game servers. Raw TCP to arbitrary clients needs `cloudflared` on the client, and UDP isn't offered at all.
- Cloudflare Spectrum covers only Minecraft, as a paid add-on to the Pro plan. Generic UDP, like Factorio's, is Enterprise-only.
- Streaming video (Jellyfin) through the free tunnel is against Cloudflare's terms.

Pangolin does HTTP now and raw TCP and UDP for games later, can put Pocket ID SSO in front of HTTP apps, and keeps the edge off the homelab.

- **Newt** (Pangolin's connector) runs **in the cluster**, as a Deployment in its own chart.
    - Public apps only exist when Kubernetes works, so a connector that survives Kubernetes buys nothing. The VPN is separate (below).
    - Its resources are **blueprints from Kubernetes Service annotations** (`pangolin.net/blueprint`), so cdk8s declares which hostnames are public, next to each app's `HTTPGateway`.
- **Public DNS** is a wildcard `*.<domain>` to the VPS, managed by the edge app. LAN-only names resolve publicly too, which the "LAN or VPN only" page needs. On the LAN, UniFi's per-name records win.
    - So Cloudflare needs no external-dns instance.
    - Game hostnames get their own DNS-only records later.
- **Pangolin terminates TLS on the VPS** with its own wildcard certificate (Traefik, DNS-01 with the Cloudflare token), then forwards over the WireGuard tunnel to the `public` gateway on 8443.
- **Jellyfin stays off the public path** and is used over the VPN.

### VPN: Headscale on the VPS

- **Clients:** Tailscale's official apps, each pointed at the Headscale server.
- **Subnet router:** the Talos `tailscale` extension on every node, with `--login-server`, advertising the Homelab network. It's not a pod, so it survives Kubernetes breaking.
- **If all three nodes are down,** Teleport reaches UniFi, which is what I'd need then anyway.
- **Install:** from its `.deb` as a systemd service, not in Docker and not behind Pangolin's Traefik. Its maintainers don't support containers or reverse proxies. It does its own TLS (built-in ACME), on 443 of a second IPv4 address (a Hetzner floating IP).
- **Support** (v0.29.9, December 2026): it's actively maintained, and aimed at personal use, which this is.
    - Subnet routers, exit nodes, ACLs, MagicDNS, an embedded DERP relay and OIDC (Pocket ID) all work.
    - OIDC groups can't be used in ACLs, so ACLs name users.
    - There's no Funnel or Serve, and Tailscale's Kubernetes operator doesn't support Headscale. Neither is needed here.

### The edge app: `apps/edge`, deployed with Alchemy

A new TypeScript app in the monorepo, using Alchemy with `@alchemy.run/hetzner` (Alchemy is Effect-based, and runs on Node ≥ 24.11). Everything is in code, and `alchemy deploy` builds it from nothing.

- **Hetzner resources:**
    - `Server`: a small shared-vCPU type with ≥ 2 GB RAM, about €5 a month.
    - A `PrimaryIp` for Pangolin and a `FloatingIp` for Headscale. Both outlive the server, so replacing it keeps the addresses.
    - A `Firewall`: TCP 80 and 443, Pangolin's WireGuard UDP ports, DERP's UDP 3478, and later game ports.
    - A `Volume` for state (Pangolin's database and certificates, Headscale's database), so a replaced server keeps it.
    - An `SshKey`.
- **Cloudflare DNS:** the wildcard, `pangolin.<domain>` and `headscale.<domain>`, through Alchemy's Cloudflare provider.
- **Software:**
    - Alchemy has no Docker support of its own. The server's cloud-init installs Docker and Headscale's package.
    - Each deploy copies the compose file and config files, rendered in TypeScript, over Alchemy's SSH (`Hetzner.Ssh` `scp`), and runs `docker compose up -d` and `systemctl reload headscale`. It's an imperative step, but idempotent.
    - Changing cloud-init replaces the server. That's why state lives on the volume.
- **No first-run clickops:**
    - **Pangolin:** set `PANGOLIN_SETUP_TOKEN` to a generated secret, then call its `set-server-admin` API with that token. Then it needs an organisation, the Integration API turned on (`config.yml`), and an API key for blueprints.
    - **Headscale:** users, pre-auth keys (for the Talos extension) and the ACL policy, all through its CLI over SSH, or its config files.
- **Secrets:**
    - The Hetzner and Cloudflare tokens and Pangolin's admin password come from 1Password through secretspec, like the homelab.
    - Keys the cluster needs, like Newt's site credentials and Headscale's pre-auth key, are pushed to 1Password, and ESO reads them in the cluster.
    - The Talos extension's key goes into the machine config at render time.
- **Alchemy state** holds the servers' SSH deploy keys, so it goes in Alchemy's remote state store on Cloudflare, not in the repo.

Since the VPS is Docker plus files rendered by Alchemy, my NixOS config isn't needed.

### Later: game servers

- **Routing:** game servers would be TCPRoutes and UDPRoutes on a gateway, plus raw resources on Pangolin.
    - That needs Gateway API ≥ v1.6, since external-dns 0.24 reads TCPRoute v1. The repo has v1.4.0, so Envoy Gateway gets upgraded too (v1.6.0 now, v1.10.1 is current).
    - Not part of this plan, but the shape above takes them without changes.
- **Several Minecraft servers on 25565 don't need several IPs:**
    - **mc-router** ([itzg/mc-router](https://github.com/itzg/mc-router)) listens on one port and picks the server by the hostname the player typed. It runs in the cluster, behind one raw TCP resource on 25565.
    - **SRV records** (`_minecraft._tcp.<name>`) can also point names at different ports with no port typed. Java Edition only.
    - **More floating IPs** on the one VPS also work (Alchemy has `FloatingIp`), at a small monthly cost each. They need Pangolin to bind raw resources per IP, which is unverified.

### Construct tree

```text
RootConstruct ("default")
├─ system: SystemChartsConstruct ("sys")
│  ├─ cilium: CiliumChart                          // real cluster: LB IPAM and L2 announcements
│  │  ├─ lbPool: CiliumLoadBalancerIPPool ("gateway-ip-pool")   // network.gatewayIP
│  │  └─ l2Policy: CiliumL2AnnouncementPolicy ("l2-announcements")
│  ├─ envoyGateway: EnvoyGatewayChart
│  │  ├─ gatewayClass: EnvoyGatewayClass ("gateway-class")      // Service pinned to network.gatewayIP
│  │  └─ lanOnly: LANOnlyFallback ("lan-only")    // public catch-all, a custom construct over:
│  │     ├─ gateway: Gateway ("gateway")           //   *.<domain> on 8443, wildcard certificate
│  │     ├─ page: HTTPRouteFilter ("page")         //   directResponse, the "LAN or VPN only" page
│  │     └─ route: HttpRoute ("route")             //   no hostnames, ExtensionRef → page
│  ├─ externalDNS: ExternalDNSChart ("external-dns")   [ns external-dns, real cluster only]
│  │  ├─ unifiApiKey: SharedSecret ("unifi-api-key")   // 1Password item unifi-api-key
│  │  └─ unifi: HelmRelease ("unifi")              // webhook sidecar; lan Gateways → LAN IP
│  └─ pangolin: PangolinChart ("pangolin")         [ns pangolin, real cluster only]
│     ├─ credentials: SharedSecret ("newt")        // site ID and secret, from the edge app
│     └─ newt: Deployment ("newt")                 // reads blueprint annotations
└─ (apps) HTTPGateway (changed)
   ├─ props: hostnames, access: "lan" | "public" (default "lan")
   ├─ lan: Gateway ("lan")                         // 80 and 443, as today's Gateway
   ├─ public?: Gateway ("public")                  // 8443, only with access: "public"
   └─ refs.http / refs.https                       // span both, so routes attach to both
```

- **Newt:** a `PangolinChart` ("pangolin", in `pangolin`) holds the Deployment and its credentials from 1Password, pushed there by the edge app. Each public `HTTPGateway` adds a blueprint annotation to a Service, pointing Pangolin at `public`:8443 for its hostnames. The LAN-only catch-all gets a wildcard resource, if Pangolin can do one.
- **The VPN's subnet router** is the Talos `tailscale` extension (`ExtensionServiceConfig` in `talos/patches/metal.yaml`). Its pre-auth key comes from 1Password at render time, like the other machine-config secrets.

The edge app (Alchemy, not cdk8s), for comparison:

```text
Stack ("edge")
├─ sshKey: Hetzner.SshKey
├─ pangolinIp: Hetzner.PrimaryIp                   // stable public IPv4, Pangolin's
├─ headscaleIp: Hetzner.FloatingIp (+ FloatingIpAssignment)   // Headscale's 443
├─ server: Hetzner.Server                          // cloud-init: Docker, Headscale's package, the volume
├─ volume: Hetzner.Volume                          // Pangolin and Headscale state
├─ firewall: Hetzner.Firewall
├─ dns: Cloudflare records                         // *.<domain>, pangolin.<domain>, headscale.<domain>
├─ pangolin: Pangolin                              // compose + config over SSH; headless bootstrap; site credentials → 1Password
└─ headscale: Headscale                            // config + ACLs over SSH; pre-auth keys → 1Password
```

Which apps are public: Pocket ID (so sign-in works from outside) and nothing else for now. Grafana, Longhorn, Hubble and the debug app stay LAN-only.

## Work

1. **Verify:**
    - my UniFi Network version (≥ 9, tested on 10.x);
    - whether Pangolin can do a wildcard resource, and its blueprint annotations from an in-cluster Newt;
    - its organisation and API-key setup through the API (for no clickops);
    - PROXY protocol for game servers.
2. **`apps/edge`:** Alchemy, Hetzner (server, IPs, firewall, volume) and Cloudflare DNS.
3. **Pangolin on the VPS**, bootstrapped headlessly, with its site credentials pushed to 1Password.
4. **Headscale on the VPS:** ACL policy, users and the subnet router's pre-auth key.
5. **Cilium LB IPAM and L2 announcements** on the real cluster, with the gateway's fixed LAN IP. Node IPAM stays locally.
6. **`HTTPGateway` `access`,** the `lan` and `public` Gateways, and the LAN-only catch-all. Tested locally.
7. **external-dns with UniFi.** You create `unifi-api-key`.
8. **Newt in the cluster and blueprints from `HTTPGateway`.** Pocket ID goes public.
9. **The Talos `tailscale` extension** on every node, advertising the Homelab network.
10. **Docs:** `docs/networking.md` and the edge app's README. Then delete this plan.

- Steps 2–4 create real, billed resources: you run `alchemy deploy` (I can run it when you say so).
- Steps 5, 7 and 9 only show on the real cluster: you apply them (`just talos-apply`, `just deploy`) when the servers are up.

## Alternatives considered

- **One Gateway with vhosts only:** see above. It's safe only with an explicit tunnel allowlist, and then the LAN-only page can't exist.
- **A separate Envoy fleet for public traffic:** stronger isolation, but a second set of Envoy pods for no real gain here.
- **A Cloudflare Gateway API controller** (pl4nty/cloudflare-kubernetes-gateway): it would replace Envoy for public traffic (no filters, no shared config), and it leaves DNS records behind.
- **Cloudflare Tunnel:** free and the least work, but no public TCP or UDP for games, and no video. It would have meant a second system when game servers arrive.
- **A second external-dns instance for Cloudflare:** not needed, since the public wildcard covers every name.
- **NixOS on the VPS:** Hetzner has no NixOS image, so it would mean nixos-anywhere or similar, alongside Alchemy. Docker plus rendered files is simpler.
- **frp or a plain VPS with WireGuard and nftables:** everything Pangolin does at the network level, with no UI, SSO or VPN. frp is the fallback if Pangolin disappoints.
- **playit.gg:** game-focused SaaS, with custom ports behind its premium plan. Fine for one game server, not a general edge.
- **Tailscale Funnel:** ports 443, 8443 and 10000 only, no UDP, `ts.net` names only.
- **Tailscale on the UniFi gateway:** unofficial, userspace-only and slow. Teleport covers that role.

## Open questions

- Which LAN IP for the gateway, and is the Homelab network still 192.168.2.0/24 on its own VLAN?
- Hetzner as the VPS provider (Alchemy's only VPS provider I found)? Which location?
- Should Cloudflare proxy public HTTP in front of the VPS, hiding its IP and absorbing attacks, or leave DNS-only, simpler and the same for games?

## Done when

- A LAN device resolves every app hostname to the gateway's LAN IP, with records managed by external-dns in UniFi.
- From outside, Pocket ID works through the public edge, and Grafana shows the "LAN or VPN only" page.
- The VPN reaches Grafana from outside, and its control plane keeps running with the cluster off.
- Tested locally where possible, and the docs are written.
