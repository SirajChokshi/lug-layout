#!/usr/bin/env bash
set -euo pipefail

export ONLY_BRANCH="${ONLY_BRANCH:-}"
asset_pipeline="${GITHUB_WORKSPACE}/tools/asset-pipeline"
staging="${RUNNER_TEMP}/part-bundle"
archive="${RUNNER_TEMP}/part-bundle.zip"

refuse() {
  echo "::warning title=Part bundle not reused::${KEY}: $1. Building it instead."
  echo "- Part bundle artifact for \`${KEY}\` not reused: $1. Built instead." >> "$GITHUB_STEP_SUMMARY"
  rm -rf "$staging" "$archive"
  exit 0
}

newest=$(gh api "repos/${GITHUB_REPOSITORY}/actions/artifacts?name=${KEY}&per_page=100" --jq '
  [.artifacts[] | select(.name == env.KEY and (.expired | not)
    and .workflow_run.head_repository_id == .workflow_run.repository_id
    and (env.ONLY_BRANCH == "" or .workflow_run.head_branch == env.ONLY_BRANCH))]
  | sort_by(.created_at) | last // empty | "\(.id) \(.size_in_bytes) \(.workflow_run.id)"') || refuse "the artifact list could not be read"
if [ -z "$newest" ]; then
  echo "No unexpired ${KEY} artifact from ${ONLY_BRANCH:-this repository}, so the bundle is built."
  exit 0
fi
read -r id size run <<< "$newest"
from="artifact ${id} from run ${run}"
if [ -n "$ONLY_BRANCH" ]; then
  event=$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${run}" --jq .event) || refuse "the event of run ${run} could not be read"
  case "$event" in
    push | schedule | workflow_dispatch) ;;
    *) refuse "${from} is a ${event} run, not a push, schedule or dispatch on ${ONLY_BRANCH}" ;;
  esac
fi

rm -rf "$staging" && mkdir -p "$staging"
gh api "repos/${GITHUB_REPOSITORY}/actions/artifacts/${id}/zip" > "$archive" || refuse "${from} did not download"
[ "$(stat -c %s "$archive")" = "$size" ] || refuse "${from} downloaded as $(stat -c %s "$archive") bytes, not ${size}"
unzip -q "$archive" -d "$staging" < /dev/null || refuse "${from} does not unzip"

cd "$staging"
[ -s dist/part-bundle.sha256 ] || refuse "${from} has no hash list"
[ -d dist/bundle ] && [ -d fixture-bundle ] || refuse "${from} lacks dist/bundle or fixture-bundle"
[ -z "$(find . -type l)" ] || refuse "${from} holds symbolic links"
! grep -q -v -E '^[0-9a-f]{64}  (dist/bundle|fixture-bundle)/' dist/part-bundle.sha256 || refuse "${from} lists files outside dist/bundle and fixture-bundle"
[ "$(find . -type f ! -path ./dist/part-bundle.sha256 | cut -c3- | sort)" = "$(cut -c67- dist/part-bundle.sha256 | sort)" ] || refuse "${from} does not hold exactly the files its hash list names"
sha256sum --check --quiet --strict dist/part-bundle.sha256 || refuse "a file in ${from} does not match its hash"
[ -f dist/bundle/build-key.json ] || refuse "${from} has no build-key.json file"
read -r input_key lockfile < <(jq -r '.inputKey + " " + .lockfileSha256' dist/bundle/build-key.json) || refuse "${from} has no readable build key"
[[ "$KEY" == "part-bundle-${input_key}-"* ]] || refuse "${from} was built from input key ${input_key}"
[ "$lockfile" = "$(sha256sum "${GITHUB_WORKSPACE}/pnpm-lock.yaml" | cut -d' ' -f1)" ] || refuse "${from} was built against another pnpm-lock.yaml"

rm -rf "${asset_pipeline}/dist/bundle" "${asset_pipeline}/fixture-bundle"
mkdir -p "${asset_pipeline}/dist"
mv dist/bundle dist/part-bundle.sha256 "${asset_pipeline}/dist/"
mv fixture-bundle "${asset_pipeline}/"
cd "$GITHUB_WORKSPACE" && rm -rf "$staging" "$archive"
echo "reused=true" >> "$GITHUB_OUTPUT"
echo "- Reused part bundle ${from} for \`${KEY}\`: every file matches its hash, and its build key matches." >> "$GITHUB_STEP_SUMMARY"
