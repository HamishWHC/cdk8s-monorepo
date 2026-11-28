# Releasing

The packages in `packages/` are published with npm trusted publishing (OIDC, no tokens), so every version has provenance. Pull requests (`pr.yml`) run the same checks (`checks.yml`) but can't publish. Both nightlies and releases run `release.yml`'s one job, but npm checks the calling workflow's filename, so it trusts two: `ci.yml` (which calls it for nightlies) and `release.yml` (run by hand for releases).

- **Pack once, publish what was tested.** `scripts/pack.sh` packs every package in `packages/` as `<n>-<dir>.tgz`, numbered in dependency order. CI uploads the tarballs as an artifact (`packed`), and the smoke test (`scripts/smoke/run.sh`) installs them into a fresh npm project, typechecks a consumer against them and runs it. The release job packs the same way and publishes those tarballs, in that order.
- **Only `main` can publish.** npm's trust doesn't check the branch, so the publishing job runs in the GitHub environment `npm`, which only `main` may deploy to, and npm only accepts tokens from that environment. A branch with an edited workflow gets a token npm rejects. The environment has no required reviewers, so nightlies stay automatic.
- **Releases push with a deploy key.** `GITHUB_TOKEN` can't bypass a pull-request ruleset on `main`, but deploy keys can. The key's private half is the `npm` environment secret `RELEASE_DEPLOY_KEY`, so only the release job on `main` can use it. Unlike `GITHUB_TOKEN` pushes, its pushes trigger workflows: the release commit runs CI, and so publishes a nightly of the next patch.
- **Actions are pinned to commit SHAs** (with the release as a comment), so a moved tag can't change what runs in a job holding the publishing token.

## Day to day

- **Record a change intent per package** with each user-visible change, and commit it with the change. One intent names one package, and its summary is written for that package's users, because it becomes that package's changelog entry and GitHub release notes:

    ```sh
    pnpm change cdk8s-kbld2 --bump minor --summary "Add the \`ko\` builder's \`build.flags\`."
    ```

    Each writes `.changeset/<name>.md`. `pnpm change status` shows what the pending intents would release. A package that only picks up a dependency's new version gets an "Updated dependencies" entry automatically. `homelab` has no `version`, so releases leave it alone.

- **Every push to `main` publishes a nightly** once the checks pass: `ci.yml` runs `checks.yml`, then its `nightly` job calls `release.yml` with `nightly: true`. That runs `pnpm version -r` without committing, so each nightly carries the changelog so far, then bumps every package to a prerelease of that version with `pnpm version -r prerelease --preid nightly.<UTC timestamp>.g<short sha>` (e.g. `0.5.1-nightly.20261128061928.g4ad5afa.0` after 0.5.0), and publishes under the `nightly` dist-tag. Every package gets a nightly, so their pinned dependencies on each other come from the same commit. Install with `npm install cdk8s-local@nightly`.
- **To release**, run the Release workflow by hand on `main` (Actions → Release → Run workflow), or `gh workflow run release.yml`. Its one job:
    1. runs `pnpm version -r`, which bumps the packages the intents name (and their dependents), prepends each one's `CHANGELOG.md` (`versioning.changelog.storage: repository`; oxfmt ignores these generated files) and deletes the consumed intents;
    2. builds and packs the packages;
    3. commits "Release …", tags `<package>@<version>`, and pushes both atomically to `main`. Nothing is published until the push succeeds;
    4. publishes each tarball whose version npm doesn't have yet, under `latest`, and creates a GitHub release from its changelog section for each package's version tag that has none.

    **If it fails after pushing**, start a new run (not a re-run, which would start from the old commit and apply the intents again). With no pending intents, it skips straight to publishing and releasing whatever is missing.

    Provenance names the commit the run started from, so a release's provenance points at the commit before its release commit.

- **Publishing is pnpm's:** `pnpm pack` rewrites `workspace:` ranges to the versions being released, and `pnpm publish <tarball> --provenance` does the trusted-publishing exchange itself. npm is only needed for the one-time setup below.

## Bootstrap (done once)

Every package already exists on npm, so npm can trust the workflows for them straight away:

1. Create the GitHub environment `npm` (Settings → Environments), with deployment branches limited to `main`.
2. Trust both workflows for each package, from that environment only:

    ```sh
    npm login
    for name in cdk-typed-context cdk8s-kbld2 cdk8s-local cdk8s-opinionated-cli @hamishwhc/cdk8s-monorepo-utils; do
    	for file in release.yml ci.yml; do
    		npm trust github "$name" --file "$file" --repo HamishWHC/cdk8s-monorepo --env npm --allow-publish
    	done
    done
    ```

3. If `main` has a ruleset requiring pull requests: generate a deploy key (`ssh-keygen -t ed25519 -f release-key -N ""`), add the public half with write access under Settings → Deploy keys, the private half as the `npm` environment secret `RELEASE_DEPLOY_KEY`, and **Deploy keys** to the bypass list of `main`'s ruleset. Without a ruleset, skip this: the release job falls back to `GITHUB_TOKEN`, whose pushes don't trigger CI (so a release isn't followed by a nightly).
4. On npmjs.com, set each package's publishing access to require two-factor authentication and disallow tokens. Trusted publishing still works; long-lived tokens can't publish.
5. Deprecate the retired TypeScript config package, which nothing depends on any more:

    ```sh
    npm deprecate @hamishwhc/cdk8s-monorepo-typescript-config "No longer used: the packages no longer depend on it."
    ```
