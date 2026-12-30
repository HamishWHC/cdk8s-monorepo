---
"cdk8s-local": minor
---

Add a `preDeploy` hook, run once the cluster exists and images are built, just before the manifests are deployed. Use it to place what mustn't be in the manifests, such as a secret the cluster bootstraps from.
