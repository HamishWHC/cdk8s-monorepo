# Homelab networking: DNS, LAN and public gateways, tunnel, VPN

Repo: cdk8s-monorepo (apps/homelab, new apps/edge)
Status: in progress
Depends on: none

## Goal

- Every app has one hostname that works everywhere.
- On the LAN it resolves to a private IP.
- From outside, public apps go through a tunnel that hides my home IP. LAN-only apps say "this application is only available on the LAN or via VPN".
- A VPN reaches the LAN-only apps from outside. Its control plane keeps working when the homelab doesn't.
- Game servers (TCP and UDP) can be added later without redoing any of this.

## Decisions so far

- **HTTP goes through Cloudflare Tunnel.** `cloudflared` in the cluster only connects out, so there's no origin to protect: no open ports, no origin mTLS, no firewall of Cloudflare's IPs.
- **LAN devices resolve every app hostname, LAN-only or public, to private IPs.** UniFi forwards the homelab's domain to a BIND server in the cluster, which external-dns fills. The homelab holds no UniFi credentials.
- **Public DNS has a record per app, no wildcard,** so a typo gets "not found" rather than the LAN-only page. Public apps' records go to the tunnel, and so do LAN-only apps' while `publicAccess.lanOnlyPage` is on (the default), so someone outside sees "LAN or VPN only" rather than a DNS error. Records can only be found by guessing or crawling: unlike certificates, they're in no public log.
- **Cloudflare's edge certificates are wildcard advanced certificates** (Advanced Certificate Manager, about US$10 a month): the free one only covers one level below the zone, and names like `*.lab.home.minerva.cx` go deeper. Wildcards, not Total TLS, whose per-name certificates would list every app in Certificate Transparency logs. I order them by hand in Cloudflare as new subdomain levels appear (only a handful), not in code; Cloudflare renews them.
- **One Envoy, two kinds of Gateway** (`lan` and `public`), not vhosts alone (see below).
- **LoadBalancer addresses come from Cilium LB IPAM, `192.168.2.32`–`.63`** on the Homelab network (VLAN 2). The gateway has its own one-address pool (`.32`), so guests can be allowed to it alone. DNS follows the addresses from the Gateways' status.
- **The VPN is NetBird, self-hosted on a VPS**, so Pocket ID groups drive its access policies (JWT group sync), which Headscale can't do. VPN users come out in Trusted, Untrusted or Management (offered by group, chosen on the client), through routing peers on the cluster for now and a dedicated device later.
- **The VPS is a DigitalOcean Droplet in Sydney** (Basic 2 GB, about A$18.47 a month), for now.
- **It's deployed with [Alchemy](https://alchemy.run), from a new app `apps/edge`** (not cdk8s), with no clickops or manual steps. Alchemy's state is in its Cloudflare state store (`Cloudflare.state()`), since there's no DigitalOcean one.
- **Alchemy only runs when the edge changes**, not as part of regular deploys. It owns what's tied to the edge and rarely changes; everything that changes with apps or people is in the homelab (see "What runs where").
- **Game servers come later**, on the same VPS (Pangolin or frp for raw TCP and UDP). How they're addressed depends on Gameplane, which will manage them.
- **UniFi Teleport is the fallback** when the whole homelab is down.
- **Not Cloudflare Containers:** they only take HTTP through Workers (no inbound TCP or UDP), lose their disk when idle, and sleep.
- Moving the homelab out of this monorepo is a separate plan, the next step after this one (in the TODO). The edge's scheduled deploys come with it.

## Proposal

### What runs where

Alchemy runs occasionally, by hand for now and on a schedule later. So it owns what only changes when the edge changes and has to exist whether the homelab is up or not. Whatever changes with the apps or with people is in the homelab, on regular deploys.

| Piece                                                                                 | Where                       | Why                                                                                                                    |
| ------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Droplet, volume, reserved IP, firewall, uptime checks                                 | Alchemy                     | Only change with the edge                                                                                              |
| NetBird account settings (group sync, the `groups` claim, login expiry)               | Alchemy                     | Set once; part of how the VPN server works                                                                             |
| Pocket ID as NetBird's identity provider                                              | Alchemy                     | Set once. The client is created in the homelab (pocket-id-operator); its ID and secret reach Alchemy through 1Password |
| NetBird's `edge`, `monitoring` and `homelab` groups, the `monitoring` → `edge` policy | Alchemy                     | Belong to the VPS, and aren't Pocket ID groups, so code can create them                                                |
| A NetBird service user and token for the homelab                                      | Alchemy                     | So the homelab never holds the Droplet's bootstrap token. Written to 1Password                                         |
| Cloudflare tunnel                                                                     | Alchemy                     | Created once and rarely changed. The deploy script writes its token and ID to 1Password                                |
| Public DNS (app records, `netbird.<domain>`)                                          | homelab, external-dns       | Records follow the apps (`VirtualHost`'s DNSEndpoints); their target is the tunnel, from 1Password                     |
| Networks and access policies from Pocket ID groups                                    | homelab, a small reconciler | Change when groups change; generated from `IdPGroup`                                                                   |
| Setup keys for the routing peers and Prometheus                                       | homelab, NetBird's operator | Land straight in Kubernetes Secrets                                                                                    |
| Routing peers' nameservers                                                            | homelab, the reconciler     | The peers are in the cluster for now; they may move with them to the dedicated device                                  |

**1Password in between:** the stack outputs what the cluster needs (the tunnel's token and ID, later the homelab's NetBird token), and apps/edge's deploy script (`pnpm run deploy`) writes it to 1Password after `alchemy deploy`, with the homelab's service account from secretspec. Alchemy reads the Pocket ID client that the homelab pushes. The Droplet writes one item, its own NetBird token, at first boot (see Bootstrap).

### One Envoy, two Gateways per public app

Vhost routing alone isn't safe: the tunnel sends LAN-only apps' hostnames to us too (for the LAN-only page), and with one listener per hostname, those would reach the apps.

So there's one Envoy fleet (the one gateway class, `mergeGateways`), with two kinds of Gateway on different ports:

| Gateway  | Port               | Who reaches it                     | Attached apps                     |
| -------- | ------------------ | ---------------------------------- | --------------------------------- |
| `lan`    | 443 (80 redirects) | LAN and VPN clients, via UniFi DNS | every app                         |
| `public` | 8443               | only `cloudflared`                 | public apps, or the LAN-only page |

- **Routing:** a public app's route attaches to both Gateways, and a LAN-only app's route only to `lan`.
- **The LAN-only page:** a LAN-only app with `lanOnlyPage` gets a `public` Gateway (labelled `lan-only-page`) whose listeners only admit routes from `envoy-gateway-system`. `LANOnlyFallback` there has the one page: a ConfigMap, a `directResponse` `HTTPRouteFilter` (403) and a route with no hostnames that lists every page Gateway as a parent (a new route every 32, Gateway API's limit). It's served at the app's own URL, so a refresh after turning on the VPN works.
- **Only `cloudflared` can reach 8443.** Merged Gateways share one Service, so 8443 would otherwise also be open on the LAN IP. A `CiliumNetworkPolicy` on the Envoy pods allows 8443 only from `cloudflared`'s pods.
    - A Unix socket isn't an option: Envoy can listen on one, but Envoy Gateway and Gateway API don't expose it.
    - The alternative is a second, unmerged gateway class with a ClusterIP Service, at the cost of a second Envoy fleet.
- **Devices that skip UniFi's DNS** (iCloud Private Relay, DNS-over-HTTPS, Android Private DNS) still work: they reach public apps through the tunnel, and get the LAN-only page for LAN-only apps.

### The gateway's LAN address

- **Real cluster:** Cilium LB IPAM with L2 announcements.
    - The range is `192.168.2.32`–`.63` (`network.loadBalancer.range` in the config), on the Homelab network (VLAN 2, `192.168.2.0/24`, in home-network's `src/networks.ts`).
    - The gateway's pool is just `.32`, selecting the Envoy Service by label; everything else takes `.33`–`.63`.
    - One node answers ARP for each address, failing over in about 10–20 s.
    - It needs `l2announcements.enabled`, a higher `k8sClientRateLimit` (each Service holds a lease), and the kernel name of the R730s' LAN NIC (`network.loadBalancer.interfaces`; Talos's `lan` alias isn't visible to Cilium).
    - L2 announcements refuse `externalTrafficPolicy: Local`, since a node without the Service's pods would drop traffic. Envoy runs as a DaemonSet instead, so every node has one, and the Service keeps `Local`: Envoy sees LAN clients' addresses. The cost is a few seconds of dropped LAN connections when the Envoy on the node holding `.32` restarts. DSR is the alternative if that matters later.
    - This replaces node IPAM on the real cluster, which is the TODO already in `cilium.ts`.
- **Local cluster:** keeps node IPAM, since Docker needs it.

### Changes needed in home-network

The UniFi config lives in home-network (Alchemy, with my alchemy-unifi provider). Homelab's DHCP already starts at `.64` there (home-network #1), so `.32`–`.63` is free.

1. **Guests (Untrusted) and IoT (Open) get TCP 80 and 443 to the gateway's address only.** With split DNS they'd otherwise resolve app hostnames to it and be blocked, so guests couldn't reach even Pocket ID.
    - So the gateway gets its own one-address pool: `192.168.2.32`, selecting the Envoy Service. Other LoadBalancers take the rest of the range.
    - That gives home-network a fixed address to allow, rather than the whole pool. LAN-only apps still ask for Pocket ID sign-in.
2. **UniFi forwards the homelab's domain to BIND** at `192.168.2.33` (a `FORWARD_DOMAIN` DNS policy), and the gateway may reach it on UDP and TCP 53. Per-app records live in BIND, so home-network's static names (e.g. the NAS) and the apps' never mix. home-network takes the domain and address as constants, since the base domain will change.
3. **VPN users come out in Trusted, Untrusted or Management** (see VPN), so the firewall matrix applies to them unchanged, with no new zone. The routing peers take `.2`–`.5` on those networks, outside DHCP. If those must be recorded somewhere, it's home-network's docs.

### DNS

- **LAN:** BIND, authoritative for the main domain, at `192.168.2.33` (`network.loadBalancer.dnsAddress`), filled by external-dns 0.24 (chart 1.24) over RFC2136. Both are in `LANDNSChart` (`charts/system/lan-dns.ts`, namespace `lan-dns`).
    - external-dns reads routes on `lan` Gateways (`--gateway-label-filter` on `VirtualHost`'s `gateway-access` label), which means every app, and writes an A record per hostname, pointing at the address in the Gateway's status.
    - Updates and zone transfers (external-dns reads its records by transferring the zone) need a TSIG key, generated in the cluster (`GeneratedSecret`, backed up to 1Password in prod). Anything else may only query, and BIND doesn't recurse, so it answers nothing outside the zone.
    - The zone is in memory: it starts empty, and external-dns refills it within about a minute (30 s locally after a restart).
    - One replica: while BIND restarts or the cluster is down, LAN app names don't resolve, but the apps are down then anyway. Secondary servers would fix that if it matters.
    - The image is Canonical's `ubuntu/bind9` (9.20, Ubuntu 26.04), since ISC's is amd64-only and the local cluster is arm64.
    - **Apps stay under the homelab's subdomain** when the base domain changes, so other services in the main zone are untouched. If a name must sit in the main zone, the homelab declares it as a `DNSEndpoint` so BIND knows it too. CoreDNS with etcd could fall through to public DNS instead, but it's two more stateful components.
- **Public:** a second external-dns (`PublicDNSChart`), with the Cloudflare provider, on clusters with `publicAccess` (the real one).
    - Its only source is DNSEndpoints: each `VirtualHost` with a `public` Gateway (public apps, and LAN-only ones with the page) creates one for its hostnames, with no target. external-dns gives them `--default-targets`, `<tunnel ID>.cfargotunnel.com`, built in the pod from the `cloudflare-tunnel` item's `tunnelId`, so the ID is only in 1Password. Records are proxied (`--cloudflare-proxied`).
    - The endpoints say `A`, and become CNAMEs: external-dns 0.24 drops target-less CNAMEs before defaults apply (tested locally), while the default target's type is inferred.
    - `netbird.<domain>` is a DNS-only A record to the reserved IP, from a `DNSEndpoint` (the reserved IP is in the config too).
    - With the homelab down, the records stay in Cloudflare, so the VPN keeps resolving.
    - It uses the existing `cloudflare-token` (cert-manager's, which already edits DNS in that zone), copied into its namespace.
- **Pods** resolve app hostnames through the node's resolver, which is UniFi, which forwards to BIND, so they get the LAN IP, and Cilium handles it in-cluster. Nothing else is needed (the k3s-only `coredns-custom` trick doesn't apply).
- **Local clusters** keep their `*.k3d.hamishwhc.com` → 127.0.0.1 names. They run BIND and external-dns too (BIND on a node address), but nothing forwards to them; the Cloudflare external-dns is off.

### HTTP edge: Cloudflare Tunnel

- **`cloudflared` runs in the cluster**, in its own chart (`cloudflare-tunnel`), with two replicas.
    - It uses a locally managed config (a ConfigMap) with one catch-all rule, `https://<envoy service>:8443`, with `matchSNItoHost`: the request's hostname is the TLS server name, so Envoy picks that hostname's listener, and cloudflared verifies its certificate. Only hostnames with public records reach the tunnel.
    - It runs with the tunnel's token (`TUNNEL_TOKEN`), from the `cloudflare-tunnel` item (a `SharedSecret`, since the public external-dns reads its `tunnelId`).
    - A policy lets only Prometheus reach it, for metrics.
- **The tunnel itself** has to be created through Cloudflare's API somewhere. The edge app creates it (Alchemy's `Tunnel`, with `configSrc: "local"`), and its deploy script writes the token and ID to 1Password (reading them from Alchemy's state, `alchemy state read --reveal`), so there's no dashboard step.
- **Limits:**
    - Video is against Cloudflare's terms on the free plan, so Jellyfin is used over the VPN.
    - Uploads may be limited to 100 MB per request (unverified).
    - Cloudflare sees the plaintext, as with any proxy.
- **Which apps are public:** Pocket ID (so sign-in works from outside) and nothing else for now. Grafana, Longhorn, Hubble and the debug app stay LAN-only.

### VPN: NetBird on the VPS

- **The control plane** runs on the VPS: NetBird 0.86's `netbird-server` (management, signal, the relay over WebSocket on 443, and STUN on UDP 3478, in one process) with its embedded identity provider (Dex), plus the dashboard and Traefik.
- **Pocket ID is an identity provider in NetBird** (type `pocketid`), set by Alchemy: a confidential client with PKCE off, redirecting to `https://netbird.<domain>/oauth2/callback`.
    - The client is an `OIDCClient` in the homelab, which needs a way to turn PKCE off.
    - Its ID and secret go to 1Password with an ESO `PushSecret` (to verify with the 1Password SDK provider), for Alchemy to read.
    - NetBird reaches Pocket ID through the tunnel, so Pocket ID has to be public first (step 6).
- **Groups come from Pocket ID:** JWT group sync reads the `groups` claim at each login and adds the user to matching NetBird groups (`groups_propagation_enabled`, so their existing devices follow).
    - Synced groups only exist after someone in them has logged in, and the API can't create them: an API-made group with the same name stops the sync.
    - So the homelab's reconciler looks them up by name. A policy on a group nobody has logged in with yet waits until someone has, and the reconciler never deletes synced groups.
- **VPN users come out in Trusted, Untrusted or Management**, so UniFi's firewall treats them like devices on those networks:
    - **One routing peer per VLAN.** A routing peer masquerades, so traffic it forwards comes from its own address, in its own VLAN.
    - **NetBird Networks, not routes** (routes are deprecated): one Network per VLAN (`trusted`, `untrusted`, `management`), each with its routing peer and a resource for the home networks (`192.168.0.0/16`). Resource names are unique, so each overlapping resource shows up separately on the client.
    - **Access policies decide who gets which.** Networks have no distribution groups: a device only gets a resource's route if a policy lets it in.
        - `family` get Trusted, `admins` get Trusted and Management, and `friends` get Untrusted.
        - For one-off grants, there's a Pocket ID group per network: `vpn-trusted` (inherits `family` and `admins`), `vpn-management` (inherits `admins`) and `vpn-untrusted` (inherits `friends`).
        - Inheritance only exists in the homelab's code, not in the `groups` claim, so each network's policy admits its group and everything it inherits. The reconciler generates them from the `IdPGroup`s.
    - **I choose between mine** with `netbird networks select <name>`, or Advanced → Resources in the GUI. Trusted is the default; how the client picks between overlapping selected resources is checked in step 9.
    - **DNS:** NetBird's nameserver groups send the homelab's domain to the UniFi gateway, so VPN users get the same split DNS as the LAN.
- **Where the routing peers run: on the cluster for now, a dedicated device later** (TODO).
    - **Talos:** a `VLANConfig` per VLAN (Trusted 10, Untrusted 11, Management 1) on each node's NIC, with no address. The node itself isn't on those networks; the link only carries the pods' traffic. The servers' switch ports carry those VLANs tagged, with Homelab untagged.
    - **Pods:** each peer is a NetBird container with a second interface from **Multus** (a macvlan on that VLAN's link).
        - It has a fixed address in `.2`–`.5`, below every network's DHCP range.
        - Its route for `192.168.0.0/16` goes out that interface. Its default route stays on Cilium, so it reaches the VPS through the cluster.
        - It runs NetBird in netstack (userspace) mode: no capabilities, no TUN device and no `ip_forward` sysctl. It forwards from its own sockets, which is masquerading anyway. Kernel mode, if netstack is too slow, needs `NET_ADMIN` and an unsafe sysctl allowed in Talos's kubelet config.
        - Cilium needs `cni.exclusive: false` to coexist with Multus.
    - **Risks:** the servers' ports reach my own and guests' networks, so a compromised node could join them. The peers die with Kubernetes, and then Teleport is the fallback. Both go away with the dedicated device.
    - **Later:** a Raspberry Pi (or the NAS) on a trunk port runs the same peers in containers, and survives the homelab being down.
- **With Pocket ID down:**
    - Connected devices keep their tunnels.
    - Devices logged in through Pocket ID can't log in again once their login expires (24 hours by default), so the expiry is set long (e.g. 180 days).
    - The routing peers and the VPS use setup keys, not Pocket ID, and don't expire.
    - **The fallback is NetBird's owner account**, a local user in its embedded identity provider with a password from 1Password. Local sign-in always shows next to Pocket ID, and local users skip group sync, so I can always get into the dashboard. Pocket ID users' dashboard sessions may end until it's back.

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
    - A Droplet, a reserved IP, and a firewall allowing TCP 443 and UDP 3478 (STUN), and later game ports. Port 80 isn't needed: Traefik gets its certificate through TLS-ALPN on 443. The firewall selects the Droplet by tag, so a replacement is covered from its first boot.
    - A block-storage volume for NetBird's database, so a replaced Droplet keeps it. It's attached through the Droplet's `volumes`, so Alchemy deletes the old Droplet before creating the new one, and only one NetBird ever has the database open. That's a few minutes of control-plane downtime per rebuild.
- **Software, with no SSH:** the Droplet is never logged in to or changed after boot.
    - Its cloud-init (`userData`, rendered in TypeScript) installs Docker, mounts the volume, writes the compose and config files, and starts NetBird: `netbird-server`, the dashboard, Traefik, a NetBird client (see metrics) and node-exporter.
    - Any change to it replaces the Droplet, which Alchemy does. The reserved IP moves across in one step and the volume reattaches. Connected peers keep their tunnels meanwhile.
- **Bootstrap, headless:**
    - On the first boot (no database on the volume yet), cloud-init starts `netbird-server` with `NB_SETUP_PAT_ENABLED` and calls `POST /api/setup` over the compose network before starting Traefik, so nothing outside can reach the unauthenticated setup endpoint first. That creates the owner account (the local fallback) and a short-lived token.
    - With that token it creates a service user for Alchemy, and writes the service user's token to the `edge` vault. So the Droplet's 1Password token can write to that vault, and only that one. Only the Droplet ever has the bootstrap token, so this step can't happen anywhere else.
    - Alchemy's NetBird resources (account settings, the Pocket ID provider, the `edge`, `monitoring` and `homelab` groups, the monitoring policy, the homelab's service user) are a small custom provider over NetBird's REST API, like alchemy-unifi. It reads the token from 1Password, waiting for it on the first deploy.
    - The homelab's NetBird operator and reconciler use the homelab's own service user, whose token Alchemy writes to 1Password.
- **No clickops:** the tunnel comes through Cloudflare's API, NetBird through its own, and the DNS records from external-dns.
- **Secrets:**
    - The DigitalOcean and Cloudflare tokens come from 1Password through secretspec, like the homelab.
    - The VPS's own secrets (NetBird's store encryption key, its owner password, its Pocket ID client secret) shouldn't sit in `userData`, which DigitalOcean's API and metadata service show to anyone with the account or a foothold on the box. Instead, cloud-init has a 1Password service-account token that can only read an `edge` vault, and fetches the rest at boot.
    - What the cluster needs from the edge (the tunnel's token and ID, the homelab's NetBird token) is written to 1Password for ESO by the deploy script (see "What runs where"). Setup keys come from NetBird's operator in the cluster, so they never pass through 1Password.
    - The store encryption key lives only in 1Password: without it NetBird's encrypted user data can't be recovered.
- **Alchemy state** goes in `Cloudflare.state()`, not in the repo. Alchemy has no DigitalOcean state store. It's created once with `alchemy state bootstrap`; CI fails rather than create it.
- **Alchemy is still beta** (2.0.0-beta.88, the first release with the DigitalOcean package), with breaking changes in every release. `apps/edge` pins it exactly, with Effect 4.2.

### Keeping the VPS patched and secure

- **Rebuilt, not patched in place:**
    - `replaceAfter: "30 days"` rebuilds the Droplet on DigitalOcean's current Ubuntu LTS image at the first `alchemy deploy` after it's 30 days old. Alchemy isn't a controller, so nothing happens without a deploy.
    - Once the homelab and edge apps are in their own repo (the next step after this plan), a scheduled GitHub Actions workflow runs `alchemy deploy`, so the rebuild happens without me. Until then, I deploy by hand.
    - A Prometheus alert fires when the Droplet has been up for more than 35 days (node-exporter's boot time), in case the scheduled deploy stops working.
    - DigitalOcean refreshes its base images only now and then, so a new Droplet can start weeks of updates behind. cloud-init upgrades every package and reboots if needed (`package_update`, `package_upgrade`, `package_reboot_if_required`) before NetBird starts. NetBird runs from a systemd unit, so it comes up after that reboot without cloud-init.
    - Between rebuilds, `unattended-upgrades` installs security updates daily and reboots at 4 am when a kernel or libc update needs it.
    - Major OS upgrades are an image change in code (e.g. the next LTS), which also replaces the Droplet.
- **Containers pinned and updated by PR:**
    - NetBird's images (0.86.1 now) and Traefik's are pinned by version and digest in `apps/edge`. NetBird's quickstart uses `latest`.
    - Renovate opens PRs for new versions, here and for the homelab's charts and images. The repo has no Renovate yet, so that's its own small step.
    - Merging and running `alchemy deploy` rolls them out, which replaces the Droplet.
    - Deploys are manual from my machine until the move to the new repo. After that, GitHub Actions deploys on a schedule, with the edge's credentials (the 1Password service-account token, the Cloudflare and DigitalOcean tokens) as repo secrets. That's the edge's only, never the homelab's.
- **Attack surface:**
    - DigitalOcean's Cloud Firewall allows only TCP 443 (NetBird's management, signal, relay, dashboard and identity provider, and ACME) and UDP 3478 (STUN). Nothing else, including SSH.
    - `sshd` is disabled. Break-glass is DigitalOcean's web console with a root password from 1Password, or simply replacing the Droplet.
    - Docker publishes those ports, plus the metrics ports, which the Cloud Firewall blocks from outside (see below). Containers run as non-root where NetBird's images allow, with read-only root filesystems where possible.
    - `netbird.<domain>` is DNS-only, not proxied: NetBird's gRPC and UDP don't go through Cloudflare's proxy.
- **Knowing when something's wrong:**
    - **Metrics over NetBird.**
        - The VPS is a NetBird peer itself: a client container on the host network, tagged `edge`, with an ephemeral peer from a one-off key it creates through the local API at boot.
        - node-exporter (`:9100`) and `netbird-server`'s metrics (`:9090`, covering management, signal and relay) are on the host. NetBird can't bind its metrics to one address and doesn't authenticate them, but the Cloud Firewall is outside the Droplet and drops everything except 443 and 3478, so they're only reachable over WireGuard.
        - Prometheus gets an `nblink` sidecar (NetBird's unprivileged forwarder, HTTP only, no capabilities), through prometheus-operator's `containers` on the `Prometheus` resource. It forwards `localhost` ports to the VPS's `:9100` and `:9090`. Its setup key is reusable, makes ephemeral peers in the `monitoring` group, and comes from NetBird's operator.
        - A NetBird policy, from Alchemy, lets `monitoring` reach `edge` on 9090 and 9100 only. `monitoring` is created by Alchemy too, so the operator's setup key can refer to it.
        - A `ScrapeConfig` scrapes the sidecar's ports, labelled as the VPS. If the VPS or its NetBird breaks, `TargetDown` fires.
        - Logs could come later the same way, to Loki.
    - The homelab's Prometheus also probes NetBird's public endpoints from outside (blackbox exporter, already in the TODO) and alerts to Discord.
    - DigitalOcean's uptime checks (Alchemy supports them) cover the homelab itself being down.
- **Backups:** weekly volume snapshots, pruned, from the scheduled GitHub Actions run through DigitalOcean's API (Alchemy's snapshot resource only takes one when it's created). Also NetBird's database to the NAS's S3 once it exists (on the NAS list).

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
│  │  ├─ ingressPolicy: CiliumNetworkPolicy ("ingress")   // 8443 only from cloudflared
│  │  └─ lanOnly: LANOnlyFallback ("lan-only")    // the LAN-only page, a custom construct over:
│  │     ├─ body: KubeConfigMap ("body")           //   the page
│  │     ├─ page: HTTPRouteFilter ("page")         //   directResponse 403
│  │     └─ routes: HttpRoute ("route", …)         //   no hostnames, ExtensionRef → page; parents: attached page Gateways
│  ├─ lanDNS: LANDNSChart ("lan-dns")              [ns lan-dns]
│  │  ├─ tsigKey: GeneratedSecret ("tsig-key")     // external-dns's update key
│  │  ├─ bind: BindServer ("bind")                 // custom construct: ConfigMap, Deployment, LoadBalancer Service (.33), policy
│  │  └─ externalDNS: HelmRelease ("external-dns") // RFC2136; lan Gateways → their address
│  ├─ cloudflareTunnel: CloudflareTunnelChart ("cloudflare-tunnel")   [ns cloudflare-tunnel, publicAccess]
│  │  ├─ tunnel: SharedSecret ("cloudflare-tunnel")   // token and tunnelId, written by apps/edge's deploy script
│  │  ├─ config: ConfigMap ("config")              // catch-all → Envoy:8443, matchSNItoHost
│  │  ├─ deployment: Deployment ("cloudflared")    // 2 replicas
│  │  ├─ ingress: CiliumNetworkPolicy ("ingress")  // only Prometheus, to the metrics port
│  │  └─ monitor?: PodMonitor ("monitor")
│  └─ publicDNS: PublicDNSChart ("public-dns")     [ns public-dns, publicAccess]
│     ├─ crds: Include ("crds")                    // external-dns's DNSEndpoint CRD
│     ├─ externalDNS: HelmRelease ("external-dns") // source crd; default target from the tunnel item; proxied
│     └─ netbird: DNSEndpoint ("netbird")          // step 7: netbird.<domain> → the reserved IP, DNS-only
```

`VirtualHost` (was `HTTPGateway`), the custom construct each app creates in its chart (`vhost`), with its routes attached to `vhost.refs.https`:

```text
VirtualHost (props: hostnames, access?: "lan" | "public" = "lan", lanOnlyPage? = config, gatewayClass?, redirectHttpToHttps?, ports?)
├─ lan: Gateway ("lan")                            // 80 and 443 per hostname; label gateway-access: lan
├─ public?: Gateway ("public")                     // HTTPS per hostname on 8443: the app (label public), or
│                                                  //   the LAN-only page (label lan-only-page, attached to lanOnly)
├─ publicRecord?: DnsEndpoint ("public-record")    // with `public`: the hostnames, no target
├─ httpRedirectorRoute?: HttpRoute ("http-redirector-route")   // lan only
└─ refs.gateways / http / https                    // https spans both, so routes attach to both
```

For the VPN's routing peers (on the cluster for now):

```text
├─ system: SystemChartsConstruct ("sys")
│  └─ multus: MultusChart ("multus")               // Multus and the macvlan plugin; Cilium cni.exclusive: false
└─ core: CoreChartsConstruct ("core")
   ├─ metrics: MetricsChart                        // existing
   │  ├─ prometheus: Prometheus                    // + an nblink sidecar, real cluster only
   │  ├─ edgeSetupKey: SetupKey ("edge-setup-key")   // nblink's setup key (NetBird operator), group monitoring
   │  └─ edge: ScrapeConfig ("edge")               // the VPS through nblink: node-exporter, NetBird
   └─ vpn: VPNChart ("vpn")                        [ns netbird, real cluster only]
      ├─ apiToken: SharedSecret ("api-token")      // the homelab's NetBird service user, from Alchemy
      ├─ operator: HelmRelease ("operator")        // NetBird's operator: SetupKeys → Secrets
      ├─ config: NetBirdConfig ("config")          // custom construct: a ConfigMap and a Job running the reconciler
      │                                            //   Networks, policies (from IdPGroups), nameservers
      ├─ trusted: NetBirdRoutingPeer ("trusted")   // custom construct over:
      │  ├─ attachment: NetworkAttachmentDefinition ("attachment")   // macvlan on the VLAN 10 link, .2
      │  ├─ setupKey: SetupKey ("setup-key")       //   NetBird operator CRD, ephemeral off
      │  └─ deployment: Deployment ("peer")        //   NetBird (netstack), 192.168.0.0/16 via the attachment
      ├─ untrusted: NetBirdRoutingPeer ("untrusted")   // VLAN 11
      └─ management: NetBirdRoutingPeer ("management") // VLAN 1
```

The VLAN links are `VLANConfig` documents in `talos/patches/metal.yaml`.

The edge app (Alchemy, not cdk8s):

```text
Stack ("edge")
├─ ip: DigitalOcean.ReservedIp                     // survives the Droplet being replaced
├─ volume: DigitalOcean.Volume                     // NetBird's state; protected from removal
├─ droplet: DigitalOcean.Droplet                   // cloud-init: Docker, NetBird, node-exporter; volumes: [volume]; replaceAfter 30 days
├─ ipAssignment: DigitalOcean.ReservedIpAssignment // moves to a replacement in one step
├─ firewall: DigitalOcean.Firewall                 // by tag: TCP 443, UDP 3478
├─ uptime: DigitalOcean.UptimeCheck + UptimeAlert
├─ tunnel: Cloudflare.Tunnel                       // configSrc: "local"; outputs its ID; the deploy script writes ID and token → 1Password
├─ netbird (custom provider, token from the Droplet via 1Password)
│  ├─ settings: account settings                   // group sync, the groups claim, login expiry
│  ├─ pocketId: identity provider                  // client ID and secret from 1Password (pushed by the homelab)
│  ├─ groups: edge, monitoring, homelab
│  ├─ monitoringPolicy: policy                     // monitoring → edge, TCP 9090 and 9100
│  └─ homelabUser: service user + token            // output; the deploy script writes it → 1Password
(scripts/deploy.ts: alchemy deploy, then the 1Password items, with the homelab's service account from secretspec)
```

## Work

1. **Verify (done):** UniFi Network 11.1.65; Alchemy 2.0.0-beta.88 covers Cloudflare and DigitalOcean (gaps: scheduled snapshots, writing to 1Password); NetBird 0.86.1 can be set up headlessly, with a local owner as the fallback. The findings are in the sections above.
2. **home-network:** guests and IoT (Open) to `192.168.2.32` on TCP 80 and 443, and the forward of the homelab's domain to `192.168.2.33`. That's your live network: you deploy it.
3. **`VirtualHost` `access`,** the `lan` and `public` Gateways, the LAN-only page and the 8443 policy. Tested locally.
4. **Cilium LB IPAM and L2 announcements** on the real cluster. Node IPAM stays locally.
5. **LAN DNS:** BIND and external-dns (`LANDNSChart`). Tested locally.
6. **`apps/edge`:** Alchemy, the Cloudflare tunnel and its deploy script. In the homelab, the `cloudflared` chart, the Cloudflare external-dns and the per-app public records (the page tested locally; external-dns's default targets tested locally with its in-memory provider). Pocket ID goes public. You: subscribe to Advanced Certificate Manager and order the wildcard certificates by hand, set up an Alchemy profile with Cloudflare, `alchemy state bootstrap`, then `pnpm run deploy` in apps/edge before the homelab's deploy.
7. **`apps/edge`:** the DigitalOcean Droplet and NetBird, and the NetBird provider. In the homelab, the Pocket ID client (PKCE off), pushed to 1Password.
8. **Edge metrics:** the VPS as an `edge` peer with node-exporter, the `nblink` sidecar, the policy and the `ScrapeConfig`, and the "deploy the edge" alert.
9. **The routing peers:** Talos VLAN links, Multus, and `VPNChart` with NetBird's operator and the reconciler (Networks, policies, nameservers). Check how the client picks between overlapping selected resources. The switch ports for the servers need the VLANs tagged (home-network or the UniFi UI, since port assignments are managed in the UI).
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
- **external-dns writing to UniFi** (the home-operations webhook): UniFi API keys get the user's whole role, so the homelab would hold Site Admin over the network.
- **k8s_gateway** for LAN DNS: last released in 2023, and it only reads hostnames on routes, while ours are on listeners.

## Open questions

None left. The dedicated routing-peer device (Pi or NAS) is for later.

## Done when

- A LAN device resolves every app hostname to the gateway's LAN address, through UniFi's forward to the cluster's BIND.
- From outside, Pocket ID works through the tunnel, and Grafana shows the "LAN or VPN only" page.
- The VPN reaches Grafana from outside, coming out in Trusted (or Management, when I select it) for me and Untrusted for a test friend, with access from Pocket ID groups. Its control plane keeps running with the cluster off.
- Tested locally where possible, and the docs are written.
