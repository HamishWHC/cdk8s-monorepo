# cdk8s-local

## 0.5.0

### Minor Changes

- Runs on Node: shell commands go through execa instead of Bun's `$`, so Bun is no longer required. `cdk8s` and `constructs` are now peer dependencies, and cmd-ts is 0.15. The declarations now resolve with `moduleResolution: "NodeNext"`. Cilium's mount setup runs on all nodes at once, and the required programs are checked in parallel.

### Patch Changes

- Updated dependencies:
  - @hamishwhc/cdk8s-monorepo-utils@0.3.0
  - cdk8s-kbld2@0.5.0

## 0.4.1

### Patch Changes

- Same code as 0.4.0. Republished because a staged publish of 0.4.0 was mistaken for a failed one.

## 0.4.0

### Minor Changes

- 0123d2d: Support several k3d clusters at once (e.g. one per git worktree):
  - Only nodes of the configured cluster are used when finding the registry and setting up Cilium mounts (previously `k3d node list` returned every cluster's nodes).
  - The cluster's kubectl context is added to the kubeconfig but no longer switched to. Deploys pass `--kubeconfig-context k3d-<name>` to kapp instead of requiring it to be the current context. `SynthContext` exposes `clusterName` and `kubeContext`.
  - `RegistryInfo` gains `pushAddress` (`localhost:<port>`), and new clusters get a k3s registry mirror from it to the registry container. Docker no longer treats `<registry name>:<port>` as an insecure registry even though it resolves to 127.0.0.1, so push to and reference images by `pushAddress`.
  - The random registry port is checked to be free before use.
  - Cilium mount commands no longer use `docker exec -it`, so cluster creation works without a TTY (agents, CI).
  - Exports `isPortFree`, `getK3dNodes`, `K3dNode` and `RegistryInfo`.

## 0.3.2

### Patch Changes

- Updated dependencies
  - cdk8s-kbld2@0.4.0

## 0.3.1

### Patch Changes

- 0460d59: Changed `cdk8sOpinionatedCliCommand` to return the command object, so that it can be integrated into a `cmd-ts` `subcommands` function alongside other commands.

## 0.3.0

### Minor Changes

- Fixed package version mismatch due to bug in bun publish.

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @hamishwhc/cdk8s-monorepo-typescript-config@0.1.0
  - cdk8s-kbld2@0.3.0
  - @hamishwhc/cdk8s-monorepo-utils@0.2.0

## 0.2.0

### Minor Changes

- Fixed dependency packaging errors and published `utils` rather than attempting to bundle it.

### Patch Changes

- Updated dependencies
  - cdk8s-kbld2@0.2.0
  - @hamishwhc/cdk8s-monorepo-utils@0.1.0

## 0.1.0

### Minor Changes

- 0fff51b: Initial release.

### Patch Changes

- Updated dependencies [0fff51b]
  - cdk8s-kbld2@0.1.0
