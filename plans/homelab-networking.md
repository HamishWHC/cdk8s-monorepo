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
- **Public DNS points at the tunnel's entrypoint.**
- **LAN-only apps show a "LAN or VPN only" page** to anyone who reaches them from outside.
- **VPN: self-hosted is preferred, but it must survive the homelab being down.** UniFi Teleport is the fallback either way.
- **The old internal ClusterIP gateway is gone** (commit 7d79705). This plan replaces it.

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

### DNS: two external-dns instances

external-dns 0.24 (chart 1.24), in its own chart, real cluster only (`dns.enable`).

- **UniFi**, with the [UniFi webhook](https://github.com/home-operations/external-dns-unifi-webhook) 0.11 as a sidecar:
    - It reads routes on `lan` Gateways (`--gateway-label-filter`) and writes an A record per hostname, pointing at the gateway's LAN IP (from the Gateway's status).
    - UniFi can't do wildcards, so every hostname gets its own record, which external-dns does anyway.
    - It authenticates with a UniFi API key, from the 1Password item `unifi-api-key`. It needs UniFi Network ≥ 9 and is tested on 10.x: check my console's version.
- **Cloudflare**, reusing the existing `cloudflare-token`:
    - It reads routes on `public` Gateways and writes records to the tunnel's entrypoint (`--default-targets` with `--force-default-targets`).
    - A wildcard record for the LAN-only page is created once by hand or by the chart, since external-dns works per hostname.
- Each instance has its own `--txt-owner-id`.
- **Pods** resolve app hostnames through the node's resolver, which is UniFi, so they get the LAN IP, and Cilium handles it in-cluster. Nothing else is needed (the k3s-only `coredns-custom` trick doesn't apply).

### Public edge (to decide)

Cloudflare Tunnel can't serve game servers. Raw TCP to arbitrary clients needs `cloudflared` on the client, and UDP isn't offered at all. Cloudflare Spectrum covers only Minecraft, on a paid add-on to the Pro plan, and generic UDP like Factorio's is Enterprise-only. Streaming video (Jellyfin) through the free tunnel is also against Cloudflare's terms.

|                            | Cloudflare Tunnel                          | Pangolin on a small VPS                                               |
| -------------------------- | ------------------------------------------ | --------------------------------------------------------------------- |
| HTTP                       | Yes, with CDN and WAF                      | Yes, with optional Pocket ID SSO in front                             |
| Public TCP and UDP (games) | No (Spectrum: Minecraft only, paid)        | Yes (raw resources)                                                   |
| Hides the home IP          | Yes                                        | Yes (the VPS's IP is public instead)                                  |
| Cost                       | Free                                       | A VPS, about €5 a month (≥ 2 GB RAM)                                  |
| Running it                 | `cloudflared` in the cluster, nothing else | Patching a public VPS. Pangolin moves fast (v1.29, frequent releases) |
| Also gives                 | —                                          | A client VPN, if wanted (see below)                                   |
| Fails when                 | Cloudflare is down                         | The VPS is down                                                       |

- **Option A, Pangolin on a VPS now (my recommendation).** One system covers HTTP now and games later, and the VPS can also host the VPN's control plane, off the homelab.
    - Its connector (Newt) runs as the Talos `newt` system extension on each node, rather than as a pod, so it survives Kubernetes problems. Pangolin fails over between the three.
    - Public DNS can be proxied through Cloudflare for HTTP, which hides the VPS and absorbs attacks, and DNS-only for game ports.
- **Option B, Cloudflare Tunnel now, and a VPS (Pangolin or frp) when game servers arrive.** It's free and has nothing to patch today, but means two systems later.
    - `cloudflared` would run in the cluster with a locally managed config: a wildcard to `public`:8443.

Either way, Jellyfin stays off the public path and is used over the VPN.

To verify before building Option A:

- that Pangolin can forward a wildcard (for the LAN-only page);
- how its resources are declared without a Newt pod (blueprint YAML, which the cdk8s app could generate from the `public` Gateways);
- whether it can pass client IPs to game servers (PROXY protocol).

### VPN (to decide)

Whatever runs it, the control plane lives off the homelab (SaaS or the VPS), and the subnet router runs as a Talos extension on every node: not a pod, so it survives Kubernetes breaking. If all three nodes are down, Teleport reaches UniFi, which is what I'd need then anyway, since the apps would be down too.

|                  | Headscale on the VPS                | Pangolin's clients               | Tailscale (SaaS)           | NetBird (self-hosted) |
| ---------------- | ----------------------------------- | -------------------------------- | -------------------------- | --------------------- |
| Self-hosted      | Yes                                 | Yes (same VPS)                   | No                         | Yes                   |
| Clients          | Tailscale's official apps (mature)  | Pangolin's own (young, changing) | Tailscale's (mature)       | NetBird's (good)      |
| Extra system     | Yes, next to Pangolin               | No                               | No                         | Yes                   |
| Talos extension  | `tailscale` (with `--login-server`) | `newt`                           | `tailscale`                | `netbird`             |
| Free-plan limits | —                                   | —                                | 6 users, 50 tagged devices | —                     |

- **My recommendation: Headscale on the same VPS.** It's self-hosted and off the homelab, with the most mature clients.
- Pangolin's clients would mean one system instead of two, but they're young. They're worth trying first if fewer moving parts matters more.

### The VPS (if Option A)

It's outside the cluster, so it isn't cdk8s. It could be NixOS, configured from my NixOS config like the planned T3 Code VM, so it's still code, not clicked together. Where its config lives is an open question.

### Later: game servers

Game servers would be TCPRoutes and UDPRoutes on a gateway, plus raw resources on the edge. That needs Gateway API ≥ v1.6, since external-dns 0.24 reads TCPRoute v1. The repo has v1.4.0, so Envoy Gateway gets upgraded too (v1.6.0 now, v1.10.1 is current). Not part of this plan, but the shape above takes them without changes.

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
│  └─ externalDNS: ExternalDNSChart ("external-dns")   [ns external-dns, real cluster only]
│     ├─ unifiApiKey: SharedSecret ("unifi-api-key")   // 1Password item unifi-api-key
│     ├─ unifi: HelmRelease ("unifi")              // webhook sidecar; lan Gateways → LAN IP
│     ├─ cloudflareToken: SharedSecretCopy ("cloudflare-token")
│     └─ cloudflare: HelmRelease ("cloudflare")    // public Gateways → tunnel entrypoint
└─ (apps) HTTPGateway (changed)
   ├─ props: hostnames, access: "lan" | "public" (default "lan")
   ├─ lan: Gateway ("lan")                         // 80 and 443, as today's Gateway
   ├─ public?: Gateway ("public")                  // 8443, only with access: "public"
   └─ refs.http / refs.https                       // span both, so routes attach to both
```

- **Public edge, Option B:** a `CloudflareTunnelChart` with `cloudflared` and its config.
- **Public edge, Option A:** nothing in Kubernetes. Newt and the VPN's subnet router are Talos extensions (`ExtensionServiceConfig` in `talos/patches/metal.yaml`), and their keys come from 1Password at render time, like the rest of the machine-config secrets.

Which apps are public: Pocket ID (so sign-in works from outside) and nothing else for now. Grafana, Longhorn, Hubble and the debug app stay LAN-only.

## Work

1. Verify the open points: my UniFi Network version, and Pangolin's wildcard, blueprint and PROXY-protocol behaviour (if Option A).
2. Cilium LB IPAM and L2 announcements on the real cluster, with the gateway's fixed LAN IP. Node IPAM stays locally.
3. `HTTPGateway` `access`, the `lan` and `public` Gateways, and the LAN-only catch-all. Tested locally.
4. external-dns: UniFi and Cloudflare. You create `unifi-api-key`.
5. The public edge (A: the VPS, Pangolin and the Newt extension; B: `cloudflared`). Pocket ID goes public.
6. The VPN: control plane, and a subnet-router extension on every node advertising the Homelab network.
7. Docs: `docs/networking.md`, then delete this plan.

Steps 2, 4 and the Talos extensions in 5–6 only show on the real cluster: you apply those (`just talos-apply`, `just deploy`) when the servers are up.

## Alternatives considered

- **One Gateway with vhosts only:** see above. It's safe only with an explicit tunnel allowlist, and then the LAN-only page can't exist.
- **A separate Envoy fleet for public traffic:** stronger isolation, but a second set of Envoy pods for no real gain here.
- **A Cloudflare Gateway API controller** (pl4nty/cloudflare-kubernetes-gateway): it would replace Envoy for public traffic (no filters, no shared config), and it leaves DNS records behind.
- **frp or a plain VPS with WireGuard and nftables:** everything Pangolin does at the network level, with no UI, SSO or VPN. frp is the fallback if Pangolin disappoints.
- **playit.gg:** game-focused SaaS, with custom ports behind its premium plan. Fine for one game server, not a general edge.
- **Tailscale Funnel:** ports 443, 8443 and 10000 only, no UDP, `ts.net` names only.
- **Tailscale on the UniFi gateway:** unofficial, userspace-only and slow. Teleport covers that role.

## Open questions

- Public edge: Option A (Pangolin VPS now) or B (Cloudflare Tunnel now, VPS later)?
- VPN: Headscale, Pangolin's clients, or Tailscale SaaS?
- If there's a VPS: which provider, and where its NixOS config lives (my NixOS config, or this repo)?
- Which LAN IP for the gateway, and is the Homelab network still 192.168.2.0/24 on its own VLAN?

## Done when

- A LAN device resolves every app hostname to the gateway's LAN IP, with records managed by external-dns in UniFi.
- From outside, Pocket ID works through the public edge, and Grafana shows the "LAN or VPN only" page.
- The VPN reaches Grafana from outside, and its control plane keeps running with the cluster off.
- Tested locally where possible, and the docs are written.
