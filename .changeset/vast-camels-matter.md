---
"cdk8s-local": minor
---

Runs on Node: shell commands go through execa instead of Bun's `$`, so Bun is no longer required. `cdk8s` and `constructs` are now peer dependencies, and cmd-ts is 0.15. The declarations now resolve with `moduleResolution: "NodeNext"`. Cilium's mount setup runs on all nodes at once, and the required programs are checked in parallel.
