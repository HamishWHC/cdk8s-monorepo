# @hamishwhc/cdk8s-monorepo-utils

## 0.3.0

### Minor Changes

- Runs on Node, with tslog 5 and cmd-ts 0.15. Removes `objectMap`, `objectSort` and `publishSourceCustomExports`, and adds `BooleanFlag`. `CommonStartupContext.command` is typed by its `Key` parameter.

## 0.2.0

### Minor Changes

- Fixed package version mismatch due to bug in bun publish.

## 0.1.0

### Minor Changes

- Fixed dependency packaging errors and published `utils` rather than attempting to bundle it.
