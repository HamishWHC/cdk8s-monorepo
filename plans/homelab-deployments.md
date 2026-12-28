# Homelab deployments

Repo: cdk8s-monorepo (apps/homelab)
Status: proposed (the first stage is in place)
Depends on: homelab-secrets.md

## Goal

A deliberate, reviewable way to change the real cluster, for both Talos machine config and Kubernetes manifests, that I can run from anywhere and that doesn't widen what can reach the cluster.

## Decisions so far

- **Talos config is applied from the laptop**, with `just` (done; `apps/homelab/docs/talos.md`):
    - configs are rendered on demand from git and the sops bundle, and never stored;
    - `just talos-diff` shows changes, and `just talos-apply` shows the same diff and asks before applying;
    - upgrades go node by node.
- **Kubernetes manifests are deployed from the laptop too:** `just deploy` runs synth, kbld and `kapp deploy` with a diff, and asks before applying.

## Why not GitHub Actions

GitHub-hosted runners can't reach the Talos or Kubernetes APIs, and they shouldn't. Reaching them would mean either:

- a self-hosted runner inside the homelab, which runs code from the repository's workflows with cluster-admin credentials; or
- a tunnel that exposes the APIs to the internet.

Either way, GitHub would hold the cluster's keys. The benefit (deploys without the laptop) is small for one person. CI stays useful for what it does now: typechecking and synthesising the homelab app on every PR, which catches broken manifests before they're deployed.

## Proposal: later stages

1. **Now: laptop + `just`** for both Talos and Kubernetes.
2. **When the cluster runs things I rely on: GitOps for Kubernetes, with Flux.** Flux runs in the cluster and pulls, so nothing outside needs the cluster's credentials.
    - CI synthesises (`pnpm cli synth`, kbld) and commits or pushes the rendered manifests to a deploy branch or an OCI artifact.
    - Flux applies them with pruning and drift correction.
    - Talos config stays laptop-driven: it changes rarely, wants a human watching node by node, and the Talos API shouldn't be reachable from the cluster's workloads.
    - This is also when sops-in-git becomes attractive for app secrets (see homelab-secrets.md).
3. **Upgrades stay `just` recipes.** An in-cluster upgrade controller (e.g. tuppr, or system-upgrade-controller with talosctl) isn't worth it for three nodes, and it needs Talos API credentials inside the cluster.

## Alternatives considered

- **Omni** (Sidero's manager, SaaS or self-hosted): it manages machine config, upgrades and PKI through a UI, and is the polished option. But it's another system holding the PKI, and its licence for self-hosting needs checking before relying on it.
- **talhelper:** its last release (3.1.17, 2026-08) was announced as final.
- **Other config tools:** topf (PostFinance's one-shot Talos orchestrator, early-stage) and talm (Cozystack's). Both just generate configs from templates, which is what `render.sh` already does in ~60 lines, with patches I can read.
- **Talos config generated from TypeScript** (next to cdk8s): typed documents, and VMs could share the pipeline. Not worth it while the patches are a few small files. Revisit if Talos Hypervisor VMs happen.

## Open questions

- Flux, or Argo CD with its UI? (Flux fits "synth in CI, pull in the cluster" better.)

## Done when

Stage 2: Flux deploys the homelab from CI-rendered manifests, and `just deploy` is only for the local cluster.
