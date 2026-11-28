---
"cdk8s-kbld2": minor
---

`cdk8s` and `constructs` are now peer dependencies, and the package no longer depends on `@hamishwhc/cdk8s-monorepo-typescript-config`. `KbldConfig.manifest()` and `toJson()` return typed objects instead of `any`. Ships its source and declaration maps.
