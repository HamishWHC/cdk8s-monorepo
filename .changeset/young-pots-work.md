---
"cdk8s-opinionated-cli": minor
---

Runs on Node: kbld runs through execa instead of Bun's `$`, so Bun is no longer required. `cdk8s` and `constructs` are now peer dependencies, and cmd-ts is 0.15. The declarations now resolve with `moduleResolution: "NodeNext"`. `cdk8sOpinionatedCli` returns `Promise<unknown>`.
