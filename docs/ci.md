# CI

A PR is tested on its author's machine, and `main` is tested on GitHub.

| | Where | What |
| --- | --- | --- |
| Pull request | the author's machine, `pnpm verify` | every step its changed files need, in `tools/verify/src/steps.ts` |
| Pull request | GitHub, `check` in `pr-check.yml` | validates the posted report, and runs no tests |
| `main`, nightly | GitHub, `ci.yml` | the full suite |

## Why

In three passing runs measured on 2026-12-24, the full suite took about 4.5 to 5 hours of runner time over 18 jobs, and 9 to 11 hours from start to finish. Nearly all of that was waiting for a free runner, because every push to every PR queued all 18 jobs.

## What a report proves

`pnpm verify` refuses a dirty tree, a branch without its base's tip, and a head that moves during the run. It writes the commit, its tree, its base, and each step's command, exit code and time into the PR description.

The `check` job works out from the PR's own diff which steps it needs. It fails when the report is missing, malformed, or names another commit, tree or base, and when any step is missing, failed, repeated, unknown, or ran a different command. A new push has a new head, so an old report never carries over. It also fails when a commit credits Claude. A PR from a fork always fails, because its author can't vouch for it.

**What it can't prove:** that the author really ran the steps. Anyone who can edit the PR can write a report, and a PR can change the code that checks it. The full run on `main` doesn't trust the report, and is what catches a false one.

## What waits for `main`

A PR doesn't run these, and its report lists the ones its change could affect:
- client tests that `vitest --changed` finds unaffected (a change to Rust or pipeline inputs runs the whole client suite)
- browser tests outside the smoke set and the specs the PR touches
- the held-out models
- the whole-library connector survey and WASM parity sweeps

So a regression only those catch reaches `main` and is found after the merge. `pnpm land` then refuses every PR until `main` is green, except one passed with `--fixes-main`.

## Landing

PRs land one at a time with `pnpm land <number>`. When `main` has moved since the report, it merges `main` locally without committing, runs lint and typecheck on the result, undoes the merge, and lands only if they pass. It doesn't run the tests on the merged result, which `main`'s run does.

It squashes the PR. For a PR that combines separate changes, `--keep-commits` lands a merge commit instead, so each commit can be reverted alone.

`ci.yml` keeps at most one run going and one waiting on `main`, so when several PRs land together the newest commit is tested and the ones between are skipped.
