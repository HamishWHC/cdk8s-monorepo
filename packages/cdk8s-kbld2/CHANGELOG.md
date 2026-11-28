# cdk8s-kbld2

## 0.5.0

### Minor Changes

- `cdk8s` and `constructs` are now peer dependencies, and the package no longer depends on `@hamishwhc/cdk8s-monorepo-typescript-config`. `KbldConfig.manifest()` and `toJson()` return typed objects instead of `any`. Ships its source and declaration maps.

## 0.4.0

### Minor Changes

- Fix types - builder is not a nested key. This has been broken for 9 months...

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
