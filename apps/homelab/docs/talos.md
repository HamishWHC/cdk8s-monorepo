# Talos

My cluster is three Dell PowerEdge R730s running Talos Linux, each a control plane node that also runs workloads. This describes how its machine config is built and applied. The tasks are `just` recipes (`apps/homelab/justfile`; `just` lists them).

## What's where

| Path                              | What                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `talos/cluster.yaml`              | Cluster name, API endpoint and VIP, Talos and Kubernetes versions, and the nodes (name and reserved IP).                                                     |
| `talos/schematic.yaml`            | The Image Factory schematic: the system extensions in the image.                                                                                             |
| `talos/patches/controlplane.yaml` | Control plane nodes, real and local: no Flannel and no kube-proxy (Cilium replaces both), no control plane taint, and nodes may hold LoadBalancer addresses. |
| `talos/patches/metal.yaml`        | The real nodes: install disk, disk layout, the API VIP.                                                                                                      |
| `talos/patches/local.yaml`        | The local cluster only: directories in place of the real nodes' disk volumes.                                                                                |
| `talos/nodes/<name>.yaml`         | One node: its hostname. The LAN NIC alias (`lan`) is shared, in `metal.yaml`, by PCI bus path.                                                               |
| `talos/secrets.sops.yaml`         | The cluster's secrets bundle (CAs, keys, tokens), sops-encrypted (see [secrets.md](secrets.md)).                                                             |
| `talos/render.sh`                 | Renders each node's config from the above into a directory.                                                                                                  |
| `.talos/` (gitignored)            | The real cluster's `talosconfig` and `kubeconfig`, and etcd snapshots.                                                                                       |

## How configs are made

Talos 1.15's machine config is mostly separate documents (`KubeProxyConfig`, `UserVolumeConfig`, `HostnameConfig`, …) rather than sections of the old `machine:`/`cluster:` document, so the patches are multi-document YAML. `talos/render.sh`:

1. checks `talosctl` is the version `cluster.yaml` pins, so configs are generated for that version;
2. uploads `schematic.yaml` to the Image Factory, for the installer image's schematic ID (it's a hash of the file, so this is idempotent);
3. decrypts the secrets bundle with sops and runs `talosctl gen config` with the `metal` and `controlplane` patches;
4. patches the result with each `nodes/<name>.yaml` and validates it (`--mode metal --strict`).

Rendered configs contain every cluster secret, so nothing keeps them: each recipe renders into a temporary directory and deletes it. Only `talosctl` writes files with secrets, and only with mode 0600.

**Deleting a generated document** uses `$patch: delete` (Flannel). Deleting `KubeProxyConfig` isn't enough to turn kube-proxy off; it needs `enabled: false`. Removing a map key uses `$patch: delete` under the key (the taint). Patches given to `--config-patch` apply to worker configs too, even though only control plane configs are rendered. So anything that only exists in, or is only allowed in, a control plane config (the Kubernetes control plane documents, `KubeProxyConfig`) goes in `controlplane.yaml`, which the local cluster's workers don't get.

## Installing (once per node)

1. **BIOS/iDRAC:** UEFI boot, VT-x and VT-d on, and the PERC H730 in **HBA mode** (it erases its virtual disks), so Talos sees the SSDs as plain disks. Boot in UEFI mode: HBA-mode disks are reported not to boot in BIOS mode.
2. **DHCP:** a UniFi reservation for each node's LAN NIC, matching `cluster.yaml`. The VIP (`192.168.2.10`) must be outside the Homelab network's DHCP range.
3. `just talos-gen-secrets` (once per cluster), then commit `talos/secrets.sops.yaml`.
4. `just talos-schematic` prints the ISO URL. Boot each node from it, from a USB stick (iDRAC virtual media needs an Enterprise licence); it comes up in maintenance mode.
5. Set the `lan` alias's bus path in `patches/metal.yaml` from one node (`talosctl get links --insecure --nodes <ip> -o yaml`, the uplink's `busPath`; the servers are identical, so it's the same on all three), and check the disks (`talosctl get disks --insecure --nodes <ip>`).
6. `just talos-install <node>` for each node: applies its config without TLS (maintenance mode has no credentials yet), so do it from the LAN. Talos installs to disk and reboots.
7. `just talos-config`, then `just talos-bootstrap` (once, ever), then `just kubeconfig` and `just talos-health`.
8. Install Cilium before anything else (`just deploy`): the nodes stay `NotReady` until there's a CNI.

## Changing config

`just talos-diff <node>` shows what would change. `just talos-apply <node> [mode]` shows the same diff and asks before applying. `mode` is talosctl's: `auto` (reboots only if needed), `no-reboot`, `reboot`, or `try` (reverts after a minute unless confirmed with `apply-config` again). `just talos-apply-all` goes node by node and checks the cluster's health in between, because etcd changes aren't coordinated across nodes.

## Upgrading

- **Talos (or the extensions):** change `cluster.yaml` or `schematic.yaml`, and bump `talosctl` in the root `flake.nix` to match. Then run `just talos-upgrade <node>` one node at a time, with `just talos-health` in between.
- **Kubernetes:** change `cluster.yaml`, then `just talos-upgrade-k8s`.

Kubernetes is pinned to 1.37 although Talos 1.15 defaults to 1.38, because KubeVirt 1.10 is only tested up to 1.37.

## Disks

Each node has two 512 GB SATA SSDs. Talos can't mirror its system disk, and the cluster doesn't need it to: etcd has three members and replicated volumes have copies on other nodes. So the PERC is an HBA and each disk has one job.

| Disk   | Volume                                       | Size              | For                                                                                                                                       |
| ------ | -------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| System | EFI, BOOT, META, STATE                       | ~2 GB             | Talos itself.                                                                                                                             |
| System | `EPHEMERAL` (`/var`)                         | 64–100 GiB        | Container images, etcd, logs, emptyDirs. Capped, so it can't fill the disk.                                                               |
| System | `local-hostpath` (`/var/mnt/local-hostpath`) | the rest, ~370 GB | OpenEBS LocalPV hostpath, storage class `local-path` (the default). For things that replicate themselves (CloudNativePG) or can be lost.  |
| Second | `longhorn` (`/var/mnt/longhorn`)             | whole disk        | Longhorn, storage class `replicated`: volumes that must survive a node, and VM disks (live migration needs replicated RWX block volumes). |

If a node's system disk dies, the node is reinstalled, its local volumes are lost, and Longhorn rebuilds its replicas elsewhere. If the second disk dies, only Longhorn's replicas on it are lost.

The install disk is whichever SSD matches first. The `longhorn` volume takes the SSD that isn't the system disk, so the two never collide. To make the choice explicit, pin each node's install disk by serial in `nodes/<name>.yaml`.

Longhorn (`charts/system/longhorn.ts`) uses the `longhorn` volume as its data path, with the `iscsi-tools` and `util-linux-tools` extensions from `schematic.yaml`. It creates its default disk only on nodes labelled `node.longhorn.io/create-default-disk=true` (`patches/metal.yaml`), so a node without a second disk, like a future worker, can mount Longhorn volumes without holding replicas. Its UI is at `longhorn.<domain>`.

## The local cluster

`just local` (`pnpm cli local`) runs the cluster as Talos in Docker, through cdk8s-local's `talos` option (`src/cli.ts`):

- It uses the same Talos and Kubernetes versions (`cluster.yaml`), and the `controlplane` patch.
- `local.yaml` gives it a `local-hostpath` directory volume at the same path as the real disk volume, so OpenEBS, Cilium and everything else deploy as they do on the real cluster.
- It's one schedulable control plane node, like each real node. Talos's Docker provisioner only creates one control plane node, and workers would be no use: LoadBalancer Services get the addresses of nodes running their pods, and the provisioner only publishes ports on the control plane node.
- There's no Longhorn (Talos in Docker has no iSCSI), no VIP, and no real disks. The storage class `replicated` is an OpenEBS hostpath class instead, so charts that use it still deploy.

Each git worktree gets its own cluster (`scripts/local-cluster-name.sh`): `homelab-dev` for the main checkout, `homelab-<worktree directory>` for others. Its `talosconfig` and `kubeconfig` are in `~/.talos/clusters/<name>/`, and never touch the default ones: use `just local-kubectl …` and `just local-talosctl …`. Host ports 7080 and 7443 (in a worktree, a pair derived from its name, logged by `just local`, and its own Docker subnet) reach the control plane node's 80 and 443, where Envoy Gateway's LoadBalancer Services listen (Cilium gives them node addresses).
