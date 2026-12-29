# Homelab secrets

Repo: cdk8s-monorepo (apps/homelab)
Status: in progress
Depends on: none

## Goal

No secret is ever in git or `dist/` in plaintext, the laptop can be lost without losing the cluster, and a fresh cluster can be stood up from git plus one sign-in.

The Talos bundle (sops) and app secrets (1Password, External Secrets, `GeneratedSecret`, `OnePasswordSecret`) are done: see `apps/homelab/docs/secrets.md`. What's left is disaster recovery, and checking the parts only the real cluster exercises.

## Remaining

- **Break-glass age key.** Add a second recipient to `.sops.yaml`: an offline key, on paper or a YubiKey (age-plugin-yubikey). Then `sops updatekeys talos/secrets.sops.yaml`. Also keep a copy of the MacBook's age key in 1Password.
- **Etcd snapshots off the cluster** (with the backups work).
- **Check pushes on the first real deploy.** Local clusters never push, so the prod path is only checked against ESO's source (v3.0.0): items are Server items with tags, one field per key, and `IfNotExists` skips existing items. After the first deploy, check a pushed item in `Homelab`, then delete a generated Secret and confirm it comes back with the same value.
- **Create the `Cloudflare DNS` item** (API Credential, field `credential`) in `Homelab`. Local clusters never do DNS-01 (ACME is off), so `Homelab Dev` doesn't need it.

## Open questions

- Paper or YubiKey for the break-glass age key?
