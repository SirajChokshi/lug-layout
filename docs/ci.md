# CI

A PR's own run on GitHub is quick: the lints and the commit rules. Its tests run when it lands, once for the whole group it lands with: everything `main`'s own run would test, side by side on many small jobs. `main` then has nothing left to repeat.

| | Where | What |
| --- | --- | --- |
| Pull request | `pr.yml` | the `lint` lane, and no commit crediting Claude |
| Landing group | `pr.yml`, on a push to `land-group/…` | everything `main`'s run would test for the group's change, as lanes planned in `tools/verify/src/steps.ts`, on the group stacked on `main` |
| Your machine | `pnpm verify` | a PR's landing steps one after another, when you want them before pushing |
| `main`, nightly | `ci.yml` | the full suite, unless a landing group's run already passed on exactly the same files |

## How a run works

1. `plan` reads the merge commit's diff, picks the steps with `stepsFor`, and deals them to jobs with `laneJobs`. The merge commit is a PR merged into `main`, or `main` with a landing group stacked on it. A PR's own run keeps only the lanes in `OWN_CHECK_LANES` (`tools/verify/src/cli.ts`). Lints and the Rust and WASM test jobs start straight away.
2. `inputs` makes sure the Actions cache holds the build outputs the other jobs read (`.github/actions/lane-inputs`). `main-bundle.yml` fills that cache on every push to `main`, apart from `main`'s test run, which can queue for a long time. So `inputs` runs only for a group that changes the engine, the asset pipeline or the lockfile, or one that starts before that fill has finished. It starts from the newest outputs of earlier inputs and rebuilds only what the group changes. Beside it `library` computes the connector records and the whole library bake (`.github/actions/library-prebuild`) when `main` hasn't saved them for these pins yet, if a job that reads them runs.
3. One job per lane or shard restores those outputs and runs its steps. Client files are dealt by `packages/client/test-seconds.json` and browser tests by `tools/e2e/test-seconds.json`, and a change that needs more browser tests gets more browser jobs. The other packages' tests are dealt a package at a time by `tools/verify/package-seconds.json`: one job for a change that reaches a few packages, up to four for one that reaches most.
4. `check` is the required one. It works out the jobs again and passes only when `plan`, `inputs` and `library` if they were needed, and every one of them succeeded. A skipped or cancelled job fails it. It also fails when a commit credits Claude. It runs even when a newer push stops a PR's run, because a required check that is skipped counts as passed. In a landing group's run nothing requires it, so there it stops with the rest, and the next group on that branch starts at once instead of waiting for a runner to report on the old one.

To split a slow step, give it its own lane or more shards in `LANES` in `tools/verify/src/steps.ts`. No workflow changes. GitHub runs 40 of the account's jobs at a time, so more shards stop helping once a run needs more than that.

Browser tests in CI run without traces, which took a quarter of their time. When one fails, the job runs the failed tests again with traces for its artifact, and still fails.

**What it can't prove:** a PR can change the code that picks and runs its own steps. The full run on `main` is what catches that.

## The full run on `main`

A push to `ci-trial/…` runs the same full suite on a branch without merging anything. Trials wait in one line and run one at a time, oldest first (`queue: max`): several at once would share the same 40 jobs, all finish late and keep landing groups waiting. Every trial runs to its end: up to 100 can wait, and none is cancelled, also not by a newer push to its branch.

`ci.yml` splits its long jobs over job matrices, so no step waits behind another that doesn't feed it.

`verify` runs as five parts, and each of its steps names the one part it runs in (`matrix.part == '…'`, beside the scope guard it already had). `tools/asset-pipeline/src/run-scope/verify-parts.test.ts` fails when a step names no part, more than one, or one the matrix doesn't list, and when a part has no step.

| Part | Steps |
| --- | --- |
| `rust` | `lint:rust`, `lint:rust-ratchet`, `vehicle-schema:check`, `check:rust:lints`, `check:rust:compiler`, `check:rust:crates` |
| `wasm` | `wire-corpus:check`, `test:wasm` |
| `code` | `lint`, `lint:engine`, `lint:boundaries`, `check:strip-only`, `format:check`, `check:infra`, `wire-protocol:check`, `shadow-library:check`, `typecheck build`, `part-faces-parity`, `test:bundle-models`, `bench:plan-sync probe` |
| `pipeline` | `pins-parity`, `verify-ldraw`, `starter-inputs verify`, and the `--check` of `facts`, `section-vocabulary`, `inventory-errata` and `assembly-compositions` |
| `tests` | the `library-connectors` binary, the connector records, and the tests of every package but the client |

Every part restores the Rust cache `v0-rust-verify-…` and none saves it, because the cache action never replaces a key that exists: a part that saved first would leave only its own builds under the key that the pull request lanes restore (`.github/actions/rust-tools`). The `rust-cache` job fills that key instead. It runs on `main` alone, restores the same key, and only when the key is missing runs every Rust command of the parts, the engine modules' build and the release binaries, then saves, also when a check fails. `check` doesn't need it, so it never holds a landing.

`e2e` runs twenty shards and `client-tests` eight. Both take their count from the matrix (`strategy.job-total`), so changing the list is the whole change. The library bake drive runs on e2e shard 2.

## What waits for `main`

Nothing waits for `main` once a landing group's run has passed. Whatever files the group changes, a push to `land-group/…` runs every command the `verify`, `client-tests`, `e2e`, `held-out`, `library-connectors`, `library-bake`, `compile-parity` and `track-geometry-parity` jobs of `ci.yml` run on a push to `main`, with every scope flag on as that push has them (`changeBetween` in `git.ts` asks `tools/asset-pipeline/src/run-scope` with no file list, as `ci.yml` does), and `leftToMain` in `steps.ts` is empty for it whatever the change. `steps.test.ts` reads `ci.yml` and fails when a command of one of those jobs is in no lane, when a shard is missing or dealt twice, or when a scope leaves a check to `main`.

| Lane | Runs | `ci.yml` job |
| --- | --- | --- |
| `lint`, `rust-lints`, `rust-compiler`, `rust-crates`, `prove`, `pipeline`, `build` | as for any change, with `check:infra`, `starter-inputs verify` and `shadow-library:check` always | `verify` |
| `wire-corpus` | the wire corpus and `pnpm test:wasm` | `verify` (`wasm`) |
| `parity` | `part-faces-parity`, `pnpm pins-parity` | `verify` |
| `models` | `test:bundle-models`, `bench:plan-sync probe` | `verify` (`code`) |
| `all-packages` | every package's tests but the client's | `verify` (`tests`) |
| `all-client` 1 to 12 | the whole client suite, by `TEST_SHARD` | `client-tests` |
| `all-browser` 1 to 24 | `pnpm turbo run e2e`, every spec on lavapipe, by `E2E_SHARD` | `e2e` |
| `bake-drive` | `pnpm turbo run e2e:library-bake` | `e2e` (shard 2) |
| `held-out-builds`, `held-out-trains` | `HELD_OUT_PART` of the held-out run | `held-out` |
| `connector-records`, `connector-end-faces`, `connector-seats` | `library-connectors --check --only` its phases, the shadow patches, `pnpm glyph-parity` | `library-connectors` |
| `library-bake` | `library-bake --check` and the wheelset rides parity | `library-bake` |
| `compile-parity` 1 to 6, `track-parity` 1 to 6 | the sweeps, by `--shard "$LANE_SHARD"` | `compile-parity`, `track-geometry-parity` |

A lane's matrix flags give it what the job sets up: `rust` the toolchain and `main`'s Rust cache, `bake` the pinned library bake, `vulkan` lavapipe, `catalog` the `.cache/catalog` entry `main` saved under that key prefix, `records` the checked connector records and `heldOut` the held-out corpus. The last three are restores of caches only `main` saves, and the commands download or compute what a miss leaves out. A group's run never reuses `main`'s recorded pass of a WASM parity sweep; it runs the sweep.

A pull request's own `check` is unchanged: it runs the `lint` lane and the commit rules, and its log lists what it left to the group's run and, as a narrow plan would, to `main`. `pnpm verify` on your own machine plans narrowly too: the client tests the files reach, the tests of the packages they reach, and the core browser tests with any spec they edit.

Two kinds of change keep more before merging. Code that reads or writes saved layouts runs the whole client suite and the saving browser specs, and the deploy runs its browser specs (`SAVED_LAYOUTS` and `DEPLOY` in `steps.ts`).

So a regression only those catch reaches `main` and is found after the merge. `pnpm land` then refuses every PR until `main` is green, except one passed with `--fixes-main`.

## Landing

`pnpm land 12 15 19` lands PRs as a group (`tools/verify/src/batch.ts` and `group.ts`):

1. Each PR needs its own green `check` before it merges. One without it gets the `landing` label, which starts that run while the group is tested. A PR whose own check then fails is left out, and the rest are tested again without it.
2. The PRs are stacked on `main`'s tip in the order given, each as a merge commit named after it that holds the PR's own commits. One that conflicts with `main` or a PR before it, or changes nothing, is left out. A PR built on one that was left out is left out too, so that PR's commits can't land under another number. Give a stack in order, the PR the others are built on first.
3. The stack is pushed as a merge commit, `main`'s tip and the stack's tip, to the `land-group/queue` branch, and `pr.yml` runs the whole suite on it. The branch is kept between groups, so a group reads the build outputs the group before it saved in the Actions cache, and a new group's push stops whatever is left of the last one's run. When a job fails, the whole group is tested once more from the start: the lander pushes a new commit holding the same files to the same branch, and every job runs again. A failure followed by a pass of only the failed jobs would still be a failure, so nothing re-runs single jobs. When the fresh run passes, the group lands, and the lander prints a `flaky:` line with the jobs that failed the first time, the first run's link and, when it can read them from those jobs' logs, the names of the tests that failed. A group whose files already passed a group run that covers its changes isn't tested again, and a lander that is started again waits for the run already going for the same files, so stopping `pnpm land` loses no test time. `--test-only` runs a group's test and merges nothing.
4. A group that passes lands in one merge, once `main`'s newest finished check is green (it waits up to two hours for that; `--fixes-main` skips the wait). A group that turns `main` green by landing doesn't wait: see below. The lander pushes the stack to a branch of its own, opens one PR for it that lists the others, and merges that, so all of them land or none does, `main` gets one run and one deploy, and GitHub marks every PR in it as merged because `main` then holds its commits. `main` must still be where the group was tested right before the merge, GitHub's own trial merge must hold exactly the tested files, and after it `main`'s files must be those files too, or the lander says that `main` is untested. A group used to land one PR at a time, about 13 seconds each, because GitHub works out every PR's merge again whenever `main` moves.
5. A group that fails twice is halved until the first PR that fails is found. The PRs before it land, it is left out, and the ones after it go round again on the new `main`.
6. `main`'s first-parent history has one merge per group, and the group's own first-parent history (`git log --first-parent <merge>^2`) has one merge per PR. `git revert -m 1 <the PR's merge>` takes one PR back out.

Nothing merges on a PR's own check alone. `pnpm land` always runs the group first, for one PR too, and the group holds each PR's exact head.

A PR that lands alone is squashed. For one that combines separate changes, or that others are built on, `--keep-commits` lands a merge commit instead. In a group every PR keeps its commits, so the lander leaves out a PR with a commit that credits Claude, or whose author or committer isn't the owner (GitHub itself may be the committer).

`ci.yml` keeps at most one run going and one waiting on `main`, so when several merges land close together the newest commit is tested and the ones between are skipped.

## When `main`'s run skips its tests

A group's merge leaves `main` holding byte for byte the files the group's run tested. So a push run of `ci.yml` on `main` first asks `node tools/verify/src/cli.ts tested` (`tools/verify/src/tested.ts`), and tests nothing in two cases:

- **Already tested.** One run of `pr.yml` passed on the same git tree as the commit: a `push` to a `land-group/…` branch, finished `success`, on its first attempt, so nothing in it failed and was run again. `check` is then green, and the run's summary links that run and names the tree. This also needs the planner to leave nothing to `main` in a group's run for any change: `tested` asks `leftByAGroupRun` in `steps.ts`, which plans a group's run for every combination of scope flags and names each check whose covering steps the plan lacks. It names none today, so the skip is on; a check added to `MAIN_ONLY` without steps that cover it turns it off again, and `main` runs everything.
- **Not for a change to the CI itself.** A group's run is planned by `tools/verify`, set up by `.github/`, and scoped by `tools/asset-pipeline/src/run-scope`, so a group that changes one of those can't vouch for itself. `tested` walks back through `main`'s merges from the commit to the newest earlier one that `main`'s own run passed on (its `check` job succeeded, in a `ci.yml` push run on `main`), and if any file under those three paths changed since then, `main` tests everything. A commit whose run was skipped as superseded, cancelled or red doesn't count as passed, so the change stays inside the compared range until `main`'s own run has passed on it.
- **Superseded.** The commit isn't `main`'s tip any more, because something else merged since, and the tip has a run of its own that will give a verdict. This run then gives none: its `check` is skipped, neither green nor red, and `pnpm land` reads `main`'s health from the tip's run. Before it tests a commit that is still the tip, the run reads the tip five times over 20 seconds, so a merge right behind it has time to arrive.

The lander asks the first two questions before it merges (`waitsForGreenMain`). When the answer is that `main` would test nothing, because one run passed the whole suite on exactly the files the group's merge gives `main`, on its first attempt, with no other run on those files that didn't pass, and nothing that decides which tests run changed since `main`'s own last pass, and no job of that run took an earlier run's pass instead of testing (a step named *Reuse the recorded pass*), the group lands while `main` is red: its merge turns `main`'s check green. If anything can't be read, the group waits for a green `main`. `main`'s tip is still compared right before the merge, so when something else merges first, nothing lands.

Anything else tests everything: a tree no group's run passed on, a run that passed only on a second attempt, a lookup that fails or times out (the step has three minutes and may fail without failing the job), no earlier commit that `main`'s own run passed on among its last hundred merges, a tip that can't be read, or a tip with no run. The nightly run and a run started by hand never ask.
