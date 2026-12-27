#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import time
import urllib.parse

NEWEST = "Check that main has not moved on"
TURN = "Choose main CI run"
RUN_STEP = "Run full CI for this main commit"
CONTINUE = "Deploy and continue main CI"
RELEASE_STEP = "Release main CI turn"
DEFER_STEP = "Defer this main commit to the next CI run"
ACTIVE = ("queued", "in_progress", "pending", "waiting", "requested")
RUNS = "actions/workflows/ci.yml/runs"
GATED = "bundle"
SETTLE_SECONDS = 5
SETTLE_READS = 7
RECHECK_SECONDS = 15
READ_ATTEMPTS = 3
READ_ERRORS = (subprocess.CalledProcessError, KeyError, ValueError)


def api(path, method="GET", data=None):
    args = ["gh", "api", "-X", method, f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"]
    if data is not None:
        args += ["--input", "-"]
    result = subprocess.run(
        args,
        input=json.dumps(data) if data is not None else None,
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(result.stdout) if result.stdout.strip() else None


def pages(path, key):
    page = 1
    while True:
        separator = "&" if "?" in path else "?"
        items = api(f"{path}{separator}per_page=100&page={page}")[key]
        yield from items
        if len(items) < 100:
            return
        page += 1


def eligible(run):
    return run.get("head_branch") == "main" and run.get("event") in {"push", "workflow_dispatch"}


def active(run):
    return eligible(run) and run.get("status") != "completed"


def active_runs():
    listed = list(api(f"{RUNS}?branch=main&per_page=100")["workflow_runs"])
    for status in ACTIVE:
        listed += pages(f"{RUNS}?branch=main&status={status}", "workflow_runs")
    runs = {run["id"]: run for run in listed if active(run)}
    return sorted(runs.values(), key=lambda run: (run.get("status") == "pending", run["id"]))


def still_active(run):
    return active(api(f"actions/runs/{run['id']}"))


def coordinated_commit(commit):
    try:
        api(f"contents/.github/main-ci.py?ref={commit}")
        return True
    except subprocess.CalledProcessError as error:
        if "HTTP 404" in (error.stderr or ""):
            return False
        raise


def jobs_of(run):
    return list(pages(f"actions/runs/{run['id']}/jobs?filter=latest", "jobs"))


def job_named(jobs, name):
    return next((job for job in jobs if job.get("name") == name), None)


def succeeded(job, name):
    return job is not None and any(
        step["name"] == name and step.get("conclusion") == "success" for step in job.get("steps") or []
    )


def left_to_a_later_run(job):
    return succeeded(job, DEFER_STEP) or (job is not None and job.get("conclusion") == "cancelled")


def state(run, jobs=None):
    jobs = jobs_of(run) if jobs is None else jobs
    newest = job_named(jobs, NEWEST)
    turn = job_named(jobs, TURN)
    left = succeeded(newest, DEFER_STEP) or left_to_a_later_run(newest if turn is None else turn)
    if left and not succeeded(turn, RUN_STEP):
        return "deferred"
    if turn is None and newest is not None:
        return "failed" if run.get("status") == "completed" else "undecided"
    if turn is None:
        if not jobs and run.get("status") != "completed" and coordinated_commit(run["head_sha"]):
            return "undecided"
        return "legacy"
    if turn.get("conclusion") == "skipped":
        return "legacy"
    gated = job_named(jobs, GATED)
    if succeeded(turn, RUN_STEP) or (gated is not None and gated.get("conclusion") != "skipped"):
        return "released" if succeeded(job_named(jobs, CONTINUE), RELEASE_STEP) else "full"
    if gated is not None and turn.get("conclusion") == "success":
        return "deferred"
    if run.get("status") == "completed" or turn.get("conclusion") not in {None, "success"}:
        return "failed"
    return "undecided"


def decided_state(run):
    for read in range(SETTLE_READS):
        jobs = jobs_of(run)
        found = state(run, jobs)
        turn = job_named(jobs, TURN)
        started = turn is not None and (turn.get("status") == "in_progress" or turn.get("conclusion") == "success")
        if found != "undecided" or not started:
            return found
        if read + 1 < SETTLE_READS:
            time.sleep(SETTLE_SECONDS)
    return "full"


def running_full(current):
    return next(
        (run for run in active_runs() if run["id"] != current and decided_state(run) == "full" and still_active(run)),
        None,
    )


def main_tip():
    return api("git/ref/heads/main")["object"]["sha"]


def is_newest():
    commit = os.environ["GITHUB_SHA"]
    tip = main_tip()
    if tip != commit:
        print(f"Main has moved on from {commit} to {tip}, which has a CI run of its own.")
    return tip == commit


def no_full_run():
    current = int(os.environ["GITHUB_RUN_ID"])
    run = running_full(current)
    if run is None:
        time.sleep(RECHECK_SECONDS)
        run = running_full(current)
    if run is not None:
        print(f"Main CI run {run['id']} is still running; the latest main commit will be tested after it finishes.")
    return run is None


def admit():
    return is_newest() and no_full_run()


def reading(question):
    for _ in range(READ_ATTEMPTS - 1):
        try:
            return question()
        except READ_ERRORS:
            time.sleep(SETTLE_SECONDS)
    return question()


def decide(question):
    try:
        return reading(question)
    except READ_ERRORS as error:
        print(f"::warning::Could not read main or its other CI runs; running full CI: {error}")
        return True


def follow(deferring=False):
    own = int(os.environ["GITHUB_RUN_ID"])
    tip = main_tip()
    query = urllib.parse.urlencode({"branch": "main", "head_sha": tip})
    for run in pages(f"{RUNS}?{query}", "workflow_runs"):
        if eligible(run) and not (deferring and run["id"] == own) and state(run) != "deferred":
            print(f"Latest main commit {tip} already has CI run {run['id']}.")
            return
    for run in active_runs():
        if run["id"] != own and decided_state(run) == "full" and still_active(run):
            print(f"Main CI run {run['id']} is active; it will continue to the latest main commit when it finishes.")
            return
    api("actions/workflows/ci.yml/dispatches", "POST", {"ref": "main", "inputs": {"follow_up": True}})
    print(f"Started CI for latest main commit {tip}.")


def hand_over():
    time.sleep(RECHECK_SECONDS)
    reading(lambda: follow(deferring=True))


def deploy():
    commit = os.environ["GITHUB_SHA"]
    api("actions/workflows/deploy.yml/dispatches", "POST", {"ref": "main", "inputs": {"commit": commit}})
    print(f"Started deployment for tested main commit {commit}.")


def main():
    questions = {"newest": is_newest, "admit": admit}
    actions = {"follow": follow, "hand-over": hand_over, "deploy": deploy}
    command = sys.argv[1] if len(sys.argv) == 2 else None
    if command in questions:
        run = decide(questions[command])
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as file:
            file.write(f"run={'true' if run else 'false'}\n")
    elif command in actions:
        actions[command]()
    else:
        raise SystemExit("usage: main-ci.py newest|admit|follow|hand-over|deploy")


if __name__ == "__main__":
    main()
