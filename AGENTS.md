# AGENTS.md: cdk8s-monorepo

Things you must know that aren't obvious from the code.

## Generated code

- **`apps/homelab/src/imports/` is generated** by `cdk8s import` (`pnpm --filter homelab import`, from `cdk8s.yaml`). Never edit it. It uses `enum`s and value imports of types, which is why homelab runs under tsx and turns off `verbatimModuleSyntax`.
- **`packages/cdk8s-local/src/k3d-config/v1alpha5.ts` is generated** from `v1alpha5.json` (`pnpm --filter cdk8s-local generate-config-types`).

## Conventions and preferences

- **Node only** for running and building (Node 22+ for consumers, 24 in CI). No Bun APIs: shell out with execa, YAML with `yaml`.
- **pnpm 12**, with the catalog in `pnpm-workspace.yaml`. Published packages' `dependencies` and `peerDependencies` use literal ranges (a consumer can't resolve `catalog:`); `devDependencies` use the catalog; `workspace:*` between our own packages (pnpm rewrites it on publish).
- **`cdk8s` and `constructs` are peer dependencies** of the libraries, so consumers have one instance of each (constructs are matched with `instanceof`).
- **`exports` point at `dist/`**, with an `@hamishwhc/cdk8s-source` condition pointing at `src/`. `customConditions` in `tsconfig.base.json` and tsx's `--conditions` in homelab enable it, so nothing needs building first.
- **Declarations must resolve with `moduleResolution: "NodeNext"`**, which the smoke test checks. cmd-ts has no `exports` map, so deep imports of its types need `.js` (`cmd-ts/dist/cjs/argparser.js`), and anything whose inferred type would mention cmd-ts internals gets an explicit annotation (e.g. `BooleanFlag`).
- **Releases** use pnpm's built-in versioning (`pnpm change`, `pnpm version -r`), not changesets. Record **one change intent per package**, with a summary written for that package's users (it becomes that package's changelog entry). See `docs/development/releasing.md`.
- **Fix lint errors in the code; don't disable rules.** The scoped `oxlint-disable-next-line` comments in the CLI packages' generic plumbing are the agreed exceptions, until those types are reworked. `no-new` is off because constructs attach themselves to their scope.
