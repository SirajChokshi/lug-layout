#!/usr/bin/env python3
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

SHA = re.compile(r"[0-9a-f]{40}")
APP_JOB = "Build the app pinned to this commit's bundle, gate it, deploy it to Production and check Production"
UPLOAD_STEPS = {
    "Upload the build output while this commit is main's tip",
    "Upload the build output if this commit is not older than Production",
}
CLOCK_TOLERANCE = 120


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(value):
    require(isinstance(value, str) and SHA.fullmatch(value) is not None, f"Invalid commit: {value!r}")
    return value


def github(path, query=None):
    args = ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"]
    if query:
        args += ["--jq", query]
    result = subprocess.run(args, check=True, capture_output=True, text=True)
    return json.loads(result.stdout)


def cloudflare(path):
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    require(account and token, "Cloudflare credentials are missing")
    request = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/workers/scripts/brick-railroad/{path}",
        headers={"Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        data = json.load(response)
    require(data.get("success") is True and isinstance(data.get("result"), dict), f"Cannot read Cloudflare {path}")
    return data["result"]


def timestamp(value):
    require(isinstance(value, str) and value, "Missing deployment timestamp")
    return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def relation(base, head):
    if base == head:
        return "identical"
    data = github(
        f"compare/{base}...{head}?per_page=1",
        "{status: .status, base: .base_commit.sha, merge_base: .merge_base_commit.sha}",
    )
    status = data.get("status")
    require(data.get("base") == base, f"Cannot compare {base} and {head}")
    if status == "ahead":
        require(data.get("merge_base") == base, f"Cannot compare {base} and {head}")
    elif status == "behind":
        require(data.get("merge_base") == head, f"Cannot compare {base} and {head}")
    elif status == "identical":
        raise RuntimeError(f"Inconsistent comparison of {base} and {head}")
    elif status != "diverged":
        raise RuntimeError(f"Cannot compare {base} and {head}")
    return status


def pages(path, key):
    page = 1
    while True:
        separator = "&" if "?" in path else "?"
        data = github(f"{path}{separator}per_page=100&page={page}")
        items = data.get(key)
        require(isinstance(items, list), f"Cannot read {path}")
        yield from items
        if len(items) < 100:
            return
        page += 1


def legacy_commit(deployment):
    deployed_at = timestamp(deployment.get("created_on"))
    runs = []
    for run in pages("actions/workflows/deploy.yml/runs?branch=main", "workflow_runs"):
        if timestamp(run.get("created_at")) > deployed_at + CLOCK_TOLERANCE:
            continue
        if timestamp(run.get("updated_at")) < deployed_at - CLOCK_TOLERANCE:
            continue
        runs.append(run)

    def uploads(run):
        found = set()
        for job in pages(f"actions/runs/{run['id']}/jobs?filter=all", "jobs"):
            if job.get("name") != APP_JOB:
                continue
            steps = job.get("steps") or []
            for index, step in enumerate(steps):
                if step.get("name") not in UPLOAD_STEPS:
                    continue
                conclusion = step.get("conclusion")
                if conclusion == "skipped":
                    continue
                following = steps[index + 1] if index + 1 < len(steps) else None
                if (
                    conclusion == "success"
                    and following is not None
                    and following.get("name") == "Wait until Production serves this build"
                    and following.get("conclusion") == "skipped"
                ):
                    continue
                if not step.get("started_at") or not step.get("completed_at"):
                    continue
                start = timestamp(step["started_at"])
                end = timestamp(step["completed_at"])
                if start - CLOCK_TOLERANCE <= deployed_at <= end + CLOCK_TOLERANCE:
                    require(job.get("head_sha") == run.get("head_sha"), "Deployment run and job commits differ")
                    found.add(sha(run.get("head_sha")))
        return found

    with ThreadPoolExecutor(max_workers=8) as pool:
        matches = set().union(*pool.map(uploads, runs))
    require(len(matches) == 1, f"Cannot identify the legacy Production commit from deployment history: {sorted(matches)}")
    return matches.pop()


def live_commit():
    deployments = cloudflare("deployments").get("deployments")
    require(isinstance(deployments, list) and deployments, "Cloudflare has no Production deployment")
    deployment = deployments[0]
    versions = deployment.get("versions")
    require(
        isinstance(versions, list)
        and len(versions) == 1
        and versions[0].get("percentage") == 100,
        "Production does not serve exactly one Worker version",
    )
    version_id = versions[0].get("version_id")
    require(isinstance(version_id, str) and version_id, "Production Worker version is missing")
    version = cloudflare(f"versions/{urllib.parse.quote(version_id, safe='')}")
    require(version.get("id") == version_id, "Cloudflare returned a different Worker version")
    annotations = version.get("annotations") or {}
    require(isinstance(annotations, dict), "Invalid Worker version annotations")
    message = annotations.get("workers/message")
    if message:
        return sha(message), {}
    cached_version = os.environ.get("LEGACY_VERSION", "")
    cached_commit = os.environ.get("LEGACY_COMMIT", "")
    if cached_version == version_id and cached_commit:
        commit = sha(cached_commit)
    else:
        commit = legacy_commit(deployment)
    return commit, {"legacy_version": version_id, "legacy_commit": commit}


def check_conclusion(commit):
    return github(
        f"commits/{commit}/check-runs?check_name=check&per_page=100",
        '[.check_runs[] | select(.app.slug == "github-actions")] | sort_by(.id) | last | {conclusion: (.conclusion // "unfinished")}',
    )["conclusion"]


def output(values):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as file:
            for key, value in values.items():
                file.write(f"{key}={value}\n")


def main():
    require(len(sys.argv) == 2 and sys.argv[1] in {"start", "before", "live"}, "usage: deploy-order.py start|before|live")
    mode = sys.argv[1]
    require(os.environ.get("GITHUB_REF") == "refs/heads/main", "Deployment is not on main")
    candidate = sha(os.environ.get("DEPLOY_SHA"))
    head = subprocess.run(["git", "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    require(head == candidate, f"Checked out {head}, expected {candidate}")

    if mode == "start" and (os.environ.get("GITHUB_EVENT_NAME") == "workflow_run" or os.environ.get("AUTOMATIC_DEPLOY") == "true"):
        conclusion = check_conclusion(candidate)
        if conclusion != "success":
            print(f"::notice::Not deployed: check ended {conclusion} on {candidate}.")
            output({"allowed": "false"})
            return

    live, cached = live_commit()
    tip = sha(github("git/ref/heads/main", "{sha: .object.sha}")["sha"])
    for commit in dict.fromkeys([candidate, live]):
        require(relation(commit, tip) in {"identical", "ahead"}, f"{commit} is not on main at {tip}")

    order = relation(live, candidate)
    require(order in {"identical", "ahead", "behind"}, f"Cannot order {candidate} relative to Production {live}")

    if mode == "live":
        require(order == "identical", f"Production serves {live}, expected {candidate}")
    elif order == "behind":
        message = f"Not deployed: {candidate} is older than Production {live}."
        require(mode == "start", message)
        print(f"::notice::{message}")
        output({"allowed": "false"})
        return

    print(f"Deployment order: candidate {candidate}, Production {live}, relation {order}.")
    output({"allowed": "true", **cached})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        detail = error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) and error.stderr else str(error)
        print(f"::error::Cannot continue deployment: {detail}", file=sys.stderr)
        sys.exit(1)
