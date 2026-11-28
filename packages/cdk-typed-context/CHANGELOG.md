# cdk-typed-context

## 0.4.0

### Minor Changes

- Works on any runtime from the published build. `constructs` is now a peer dependency, and the package no longer depends on `@hamishwhc/cdk8s-monorepo-typescript-config`. Ships its source and declaration maps, so go-to-definition opens the TypeScript source.

## 0.3.0

### Minor Changes

- Fixed package version mismatch due to bug in bun publish.

### Patch Changes

- Updated dependencies
  - @hamishwhc/cdk8s-monorepo-typescript-config@0.1.0

## 0.2.0

### Minor Changes

- Fixed dependency packaging errors and published `utils` rather than attempting to bundle it.

## 0.1.0

### Minor Changes

- 0fff51b: Initial release.
