# CI

A PR's own run on GitHub is quick: the lints, the commit rules and, when it changes `.github`, the tests that read those files. Its other tests run when it lands, once for the whole group it lands with, with only the steps the group's files need, side by side on many small jobs. `main` runs everything.

| | Where | What |
| --- | --- | --- |
| Pull request | `pr.yml` | the `lint` lane, and no commit crediting Claude |
| Landing group | `pr.yml`, on a push to `land-group/…` | every step the group's changed files need, in `tools/verify/src/steps.ts`, on the group stacked on `main` |
| Your machine | `pnpm verify` | a PR's landing steps one after another, when you want them before pushing |
| `main`, nightly | `ci.yml` | the full suite |

## How a run works

A pull request's own run does all of its work in one job, `check`: it plans the change, runs the `lint` lane and checks the commits, on one runner.

1. For a landing group, `plan` reads the merge commit's diff, picks the steps with `stepsFor`, and deals them to jobs with `laneJobs`. The merge commit is a PR merged into `main`, or `main` with a landing group stacked on it. A PR's own run keeps only the lanes in `OWN_CHECK_LANES` (`tools/verify/src/cli.ts`). Lints and the Rust and WASM test jobs start straight away.
2. `inputs` makes sure the Actions cache holds the build outputs the other jobs read (`.github/actions/lane-inputs`). `main-bundle.yml` fills that cache on every push to `main`, apart from `main`'s test run, which can queue for a long time. So `inputs` runs only for a group that changes the engine, the asset pipeline or the lockfile, or one that starts before that fill has finished.
3. One job per lane or shard restores those outputs and runs its steps. Client files are dealt by `packages/client/test-seconds.json`, the tests of the few files split into parts by `packages/client/test-unit-seconds.json`, and browser tests by `tools/e2e/test-seconds.json`, and a change that needs more browser tests gets more browser jobs. The other packages' tests are dealt a package at a time by `tools/verify/package-seconds.json`: one job for a change that reaches a few packages, up to four for one that reaches most.
4. `check` is the required one. It works out the jobs again and passes only when `plan`, `inputs` if it was needed, and every one of them succeeded. A skipped or cancelled job fails it. It also fails when a commit credits Claude.

Turbo picks the packages a change touches and the packages that depend on them, and Vitest's `--changed` follows imports. Tests also read files directly, such as workflows, documentation and data. `tools/verify/src/file-tests.ts` finds those tests by looking for the changed file's path, or a directory above it, in string literals and in `join` or `resolve` calls, and following imports from tests to the modules that name it. Tests that read a changed file under `.github` run in the pull request's own `check`, so a workflow change can't merge without them. Tests that read any other changed file outside their own package run before landing. The landing run leaves out packages that `package-tests` already tests in full and client tests that `client-tests` already runs through imports. Client tests that remain are split across the client lane's jobs, and other packages are split across the packages lane's jobs.

To split a slow step, give it its own lane or more shards in `LANES` in `tools/verify/src/steps.ts`. No workflow changes. GitHub runs 40 of the account's jobs at a time, so more shards stop helping once a run needs more than that.

Browser tests in CI run without traces, which took a quarter of their time. When one fails, the job runs the failed tests again with traces for its artifact, and still fails.

**What it can't prove:** a PR can change the code that picks and runs its own steps. The full run on `main` is what catches that.

## The full run on `main`

`ci.yml` splits its long jobs over job matrices, so no step waits behind another that doesn't feed it.

`verify` runs as five parts, and each of its steps names the one part it runs in (`matrix.part == '…'`, beside the scope guard it already had). `tools/asset-pipeline/src/run-scope/verify-parts.test.ts` fails when a step names no part, more than one, or one the matrix doesn't list, and when a part has no step.

| Part | Steps |
| --- | --- |
| `rust` | `lint:rust`, `lint:rust-ratchet`, `vehicle-schema:check`, `check:rust:lints`, `check:rust:compiler`, `check:rust:crates` |
| `wasm` | `wire-corpus:check`, `test:wasm` |
| `code` | `lint`, `lint:engine`, `lint:boundaries`, `check:strip-only`, `format:check`, `check:infra`, `wire-protocol:check`, `shadow-library:check`, `typecheck build`, `part-faces-parity`, `test:bundle-models`, `bench:plan-sync probe` |
| `pipeline` | `pins-parity`, `verify-ldraw`, `starter-inputs verify`, and the `--check` of `facts`, `section-vocabulary`, `inventory-errata` and `assembly-compositions` |
| `tests` | the `library-connectors` binary, the connector records, and the tests of every package but the client |

Every part restores the Rust cache `v0-rust-verify-…` and none saves it, because the cache action never replaces a key that exists: a part that saved first would leave only its own builds under the key that the pull request lanes restore (`.github/actions/rust-tools`). The `rust-cache` job fills that key instead. It runs on `main` alone, restores the same key, and only when the key is missing runs every Rust command of the parts, the engine modules' build and the release binaries, then saves, also when a check fails. `check` doesn't need it, so it never holds a landing. The same job also saves the compiled workspace crates in `rust-workspace-native-…` and `rust-workspace-wasm-…` when every check succeeds, keyed by the Rust sources. The Rust and WASM parts of `verify` and the pull request Rust lanes restore them, and `.github/actions/rust-workspace-cache` sets the timestamps of files whose content matches the saved cache so Cargo rebuilds only what changed. These CI jobs compile development and test builds without debug information; local builds and production profiles keep their own settings.

`e2e` runs twenty shards and `client-tests` eight. Both take their count from the matrix (`strategy.job-total`), so changing the list is the whole change. The library bake drive runs on e2e shard 2.

`main` saves Turbo's TypeScript, lint, engine and web build results, together with TypeScript's incremental files, in `web-checks-v1-…` (`.github/actions/web-checks-cache`). Later runs restore that cache, and Turbo reruns every task whose inputs changed. Locally, `pnpm typecheck` reuses TypeScript's incremental files after an edit, and `pnpm turbo run '//#lint'` reuses a previous lint result.

`held-out`, `library-bake`, `compile-parity` and `track-geometry-parity` share the three shipped WebAssembly engine modules through `.github/actions/engine-wasm`. The first of these jobs on `main` to build them saves all three immediately under `engine-wasm-v1-…`, keyed by the build inputs and the installed Rust toolchain. Later jobs restore them and check each module against the saved SHA-256 hashes, rebuilding if a module is missing or doesn't match. Other branches restore this cache and build on a miss.

Only a full dependency install on `main` saves the pnpm store, so the saved store contains every workspace package. Deployment jobs restore that store without saving it.

The final `check` job on `main` saves the times of the browser tests that passed in the Actions cache. The next full run's `bundle` job restores the newest of those times and passes the same snapshot to every `e2e` shard, which deals its tests by those times over the ones in `tools/e2e/test-seconds.json`. Without a cached snapshot, every shard uses the committed file.

`library-connectors`, `library-bake`, `compile-parity` and `track-geometry-parity` don't read the part bundle, so they start without waiting for `bundle`; the two parity sweeps wait only for `library-prebuild`. Each decides from the run's changed files whether its checks are needed.

## What waits for `main`

A landing group runs lint, typecheck and builds, the client tests its files reach, the tests of the packages it reaches, the Rust tests when Rust changed, the pipeline checks when the pipeline changed, and the core browser tests with any spec it edits. Its `check` job's log lists what it left to `main`: the other client and browser tests, the held-out models, and the whole-library, parity and WASM sweeps.

Two kinds of change keep more before merging. Code that reads or writes saved layouts runs the whole client suite and the saving browser specs, and the deploy runs its browser specs (`SAVED_LAYOUTS` and `DEPLOY` in `steps.ts`).

So a regression only those catch reaches `main` and is found after the merge. `pnpm land` then refuses every PR until `main` is green, except one passed with `--fixes-main`.

## Landing

`pnpm land 12 15 19` lands PRs as a group (`tools/verify/src/batch.ts` and `group.ts`):

1. Each PR needs its own green `check` before it merges. One without it gets the `landing` label, which starts that run while the group is tested. A PR whose own check then fails is left out, and the rest are tested again without it.
2. The PRs are stacked on `main`'s tip in the order given, each as the commit it would land as. One that conflicts with `main` or a PR before it, or changes nothing, is left out. A PR that a later one in the group is built on (the later branch holds some of its commits) lands as a merge commit, so the later one merges cleanly after it, and a PR built on one that was left out is left out too, so that PR's commits can't land under another number. Give a stack in order, the PR the others are built on first.
3. The stack is pushed as a merge commit, `main`'s tip and the stack's tip, to the `land-group/queue` branch, and `pr.yml` runs every step the group's files need on it. The branch is kept between groups, so a group reads the build outputs the group before it saved in the Actions cache, and a new group's push stops whatever is left of the last one's run. When jobs fail, the run still finishes, and then only those jobs run once more on the same files: the lander pushes the same commit to `land-retry/queue` with an `Only:` line naming them, and `plan` and `check` keep to that list there and nowhere else. A pass then counts, and the jobs are reported as flaky. If `plan`, `inputs` or anything else went wrong, the whole run is repeated instead. A group whose files already passed a group run that covers its changes isn't tested again, and a lander that is started again waits for the run already going for the same files, so stopping `pnpm land` loses no test time. `--test-only` runs a group's test and merges nothing.
4. A group that passes lands as one squash commit per PR, in order, once `main`'s newest finished check is green (it waits up to two hours for that; `--fixes-main` skips the wait). Before each merge `main` must still be where the group was tested and GitHub's own trial merge of the PR must hold exactly the tested files, and after it `main`'s files must be those files too, or landing stops.
5. A group that fails twice is halved until the first PR that fails is found. The PRs before it land, it is left out, and the ones after it go round again on the new `main`.

Nothing merges on a PR's own check alone. `pnpm land` always runs the group first, for one PR too, and the group holds each PR's exact head.

It squashes each PR. For a PR that combines separate changes, `--keep-commits` lands a merge commit instead, so each commit can be reverted alone; `--keep-commits=12,15` does that for those PRs only, which is also how to land a PR that others outside the group are built on.

`ci.yml` keeps at most one run going and one waiting on `main`, so when several PRs land together the newest commit is tested and the ones between are skipped.
