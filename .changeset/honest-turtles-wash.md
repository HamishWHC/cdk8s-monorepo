---
"cdk8s-local": minor
---

Add a `talos` option to run the local cluster as Talos Linux in Docker (`talosctl cluster create docker`) instead of k3d, with a local registry mirror. `k3d` and `talos` are mutually exclusive, which the `Config` type enforces. Its kubeconfig and talosconfig go to their own files, and the synth context gains `provider` and `kubeconfig`.
