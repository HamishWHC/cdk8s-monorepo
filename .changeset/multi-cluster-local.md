---
"cdk8s-local": minor
---

Support several k3d clusters at once (e.g. one per git worktree):

- Only nodes of the configured cluster are used when finding the registry and setting up Cilium mounts (previously `k3d node list` returned every cluster's nodes).
- The cluster's kubectl context is added to the kubeconfig but no longer switched to. Deploys pass `--kubeconfig-context k3d-<name>` to kapp instead of requiring it to be the current context. `SynthContext` exposes `clusterName` and `kubeContext`.
- `RegistryInfo` gains `pushAddress` (`localhost:<port>`), and new clusters get a k3s registry mirror from it to the registry container. Docker no longer treats `<registry name>:<port>` as an insecure registry even though it resolves to 127.0.0.1, so push to and reference images by `pushAddress`.
- The random registry port is checked to be free before use.
- Cilium mount commands no longer use `docker exec -it`, so cluster creation works without a TTY (agents, CI).
- Exports `isPortFree`, `getK3dNodes`, `K3dNode` and `RegistryInfo`.
