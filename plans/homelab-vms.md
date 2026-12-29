# Homelab VMs

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed
Depends on: homelab-secrets.md (for VM credentials)

## Goal

Run VMs (e.g. Home Assistant OS, Windows, game servers, throwaway Talos clusters) on the R730s, declared from cdk8s like everything else.

## Options

**Talos Hypervisor** (new in Talos 1.15, 2026-12-23):

- **How it works:** the `siderolabs/libvirtd` extension (KVM, QEMU, libvirt). VMs are machine-config documents (`VirtualMachineConfig`, `StoragePoolConfig`, `ContentLibraryConfig`, `VirtualMachineProfileConfig`), driven with `talosctl hypervisor start|stop|reboot|console|vnc`.
- **Strengths:** low overhead, no Kubernetes in the path, and serial and VNC consoles through the Talos API.
- **Against it here:**
    - **There's no Kubernetes API.** VMs would be Talos patches applied with `talosctl`, so they're a second pipeline next to cdk8s, per node.
    - **A VM is tied to one node:** no live migration or HA in the open-source version (those are in the paid Talos Director).
    - Disks can only grow and are left behind when removed.
    - cloud-init data sits in the machine config in plaintext.
    - Passthrough isn't documented.
    - It's days old, and running it alongside Kubernetes on one node is implied rather than documented.

**KubeVirt** (1.10, with CDI 1.67):

- **Strengths:**
    - VMs are Kubernetes objects (`VirtualMachine`, `DataVolume`), so cdk8s declares them with typed classes, kapp applies them, and Kubernetes schedules, restarts and live-migrates them.
    - It's documented on Talos, and needs no extensions: `/dev/kvm` is there.
    - It's what Cozystack (a Talos-based platform) builds on.
- **Costs:**
    - A virt-launcher pod per VM, roughly a few hundred MB above guest RAM.
    - Live migration needs replicated RWX block storage (Longhorn, on each node's second disk; see `apps/homelab/docs/talos.md#disks`).
    - Its Kubernetes support trails: 1.10 is tested up to Kubernetes 1.37, which is why the cluster is pinned there.

## Proposal

**Use KubeVirt + CDI, from cdk8s.** It's the only option that meets "managed via Kubernetes + cdk8s". Revisit Talos Hypervisor for a VM that must survive the cluster being broken (e.g. if Home Assistant shouldn't depend on etcd): it could be generated from TypeScript as a Talos patch later.

## Work

1. **Storage:** deploy Longhorn (v1 engine) on `/var/mnt/longhorn` as storage class `replicated`. The schematic already has `iscsi-tools` and `util-linux-tools`.
2. **Install:**
    - Add the KubeVirt and CDI operators and their CRs as charts.
    - Live migration: the `LiveMigration` feature and `workloadUpdateMethods: [LiveMigrate]`.
    - CDI: scratch space on `local-path`, and raised importer limits.
3. **CRD types:** the operators create the `VirtualMachine`, `DataVolume`, etc. CRDs at runtime (the release YAML only has the operator CRDs). Dump them from the local cluster (`kubectl get crd … -o yaml`), commit them, and `cdk8s import` them from disk.
4. **Apply with server-side apply:** KubeVirt 1.10's CRDs are too big for client-side apply. Check kapp's handling.
5. **VMs on the LAN:**
    - Multus with the `bridge` CNI, and a Talos `BridgeConfig` on each node's `lan` link (`talos/nodes/<name>.yaml`).
    - Cilium needs `cni.exclusive: false`, or it renames Multus's config away.
    - VMs that only need the pod network use masquerade.
6. **A `VirtualMachine` construct** with the house defaults (UEFI, virtio, a DataVolume from a URL, cloud-init from an ExternalSecret).
7. **Locally:** KubeVirt in Talos-in-Docker has no `/dev/kvm` on macOS, so the local cluster uses `useEmulation: true` (slow, but enough to test manifests).

## Known problems

- Bridging changes the node's network config. Plan which NIC and VLAN carries VMs before the first install, to avoid a reinstall-time change.
- Passthrough (GPU/USB) needs IOMMU kernel args and vfio binding in Talos: out of scope until needed.

## Done when

- A Home Assistant OS VM is declared in cdk8s, boots from a DataVolume, is reachable on the LAN, and survives draining its node (live migration).
