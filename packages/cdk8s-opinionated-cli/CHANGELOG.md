# cdk8s-opinionated-cli

## 0.5.0

### Minor Changes

- Runs on Node: kbld runs through execa instead of Bun's `$`, so Bun is no longer required. `cdk8s` and `constructs` are now peer dependencies, and cmd-ts is 0.15. The declarations now resolve with `moduleResolution: "NodeNext"`. `cdk8sOpinionatedCli` returns `Promise<unknown>`.

### Patch Changes

- Updated dependencies:
  - @hamishwhc/cdk8s-monorepo-utils@0.3.0
  - cdk8s-kbld2@0.5.0
  - cdk8s-local@0.5.0

## 0.4.2

### Patch Changes

- Updated dependencies [0123d2d]
  - cdk8s-local@0.4.0

## 0.4.1

### Patch Changes

- Updated dependencies
  - cdk8s-kbld2@0.4.0
  - cdk8s-local@0.3.2

## 0.4.0

### Minor Changes

- 0460d59: Changed `cdk8sOpinionatedCliCommand` to return the command object, so that it can be integrated into a `cmd-ts` `subcommands` function alongside other commands.

### Patch Changes

- bd617c1: Enabled command types cleanup.
- Updated dependencies [0460d59]
  - cdk8s-local@0.3.1

## 0.3.0

### Minor Changes

- Fixed package version mismatch due to bug in bun publish.

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @hamishwhc/cdk8s-monorepo-typescript-config@0.1.0
  - cdk8s-kbld2@0.3.0
  - cdk8s-local@0.3.0
  - @hamishwhc/cdk8s-monorepo-utils@0.2.0

## 0.2.0

### Minor Changes

- Fixed dependency packaging errors and published `utils` rather than attempting to bundle it.

### Patch Changes

- Updated dependencies
  - cdk8s-kbld2@0.2.0
  - cdk8s-local@0.2.0
  - @hamishwhc/cdk8s-monorepo-utils@0.1.0

## 0.1.0

### Minor Changes

- 0fff51b: Initial release.

### Patch Changes

- Updated dependencies [0fff51b]
  - cdk8s-kbld2@0.1.0
  - cdk8s-local@0.1.0
