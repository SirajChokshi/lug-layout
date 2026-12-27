import base64
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import time
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath
from urllib.parse import quote

WORKSPACE = Path(os.environ.get("GITHUB_WORKSPACE", os.getcwd()))
PRODUCERS = ("ci.yml", "main-bundle.yml")
LODS = ("standard", "low", "far")
HASH_LIST = "dist/part-bundle.sha256"
POLL_SECONDS = 30
MAX_WAIT_SECONDS = 30 * 60
MAX_DOWNLOADS = 3


def require(condition, message):
    if not condition:
        raise ValueError(message)


def command(args, timeout=60, env=None):
    return subprocess.run(
        args,
        cwd=WORKSPACE,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        env=env,
    ).stdout


def api(path):
    return json.loads(command(["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"]))


def pages(path, field):
    separator = "&" if "?" in path else "?"
    for page in range(1, 11):
        items = api(f"{path}{separator}per_page=100&page={page}")[field]
        yield from items
        if len(items) < 100:
            return


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def file_hash(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def warn(message):
    clean = str(message).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"::warning title=Part bundle not reused::{clean}", flush=True)


def trusted(run):
    repository_id = str(os.environ["GITHUB_REPOSITORY_ID"])
    return (
        str((run.get("repository") or {}).get("id")) == repository_id
        and str((run.get("head_repository") or {}).get("id")) == repository_id
        and (run.get("repository") or {}).get("full_name", "").lower()
        == os.environ["GITHUB_REPOSITORY"].lower()
        and run.get("head_branch") == "main"
        and run.get("event") in ("push", "schedule", "workflow_dispatch")
        and run.get("path", "").split("@")[0]
        in tuple(f".github/workflows/{name}" for name in PRODUCERS)
    )


def bundle_jobs(run_id, all_attempts=False):
    selection = "all" if all_attempts else "latest"
    return [
        job
        for job in pages(f"actions/runs/{int(run_id)}/jobs?filter={selection}", "jobs")
        if job.get("name") == "bundle"
    ]


def input_specs():
    inputs = json.loads((WORKSPACE / "turbo.json").read_text())["tasks"][
        "@brr/asset-pipeline#build"
    ]["inputs"]
    specs = []
    for glob in inputs:
        excluded = glob.startswith("!")
        path = glob[1:] if excluded else glob
        if path.startswith("$TURBO_ROOT$/"):
            path = path[len("$TURBO_ROOT$/") :]
        else:
            path = f"tools/asset-pipeline/{path}"
        specs.append(f":(top,glob{',exclude' if excluded else ''}){path}")
    return inputs, specs


def same_inputs(sha):
    require(isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha), "invalid commit")
    head = command(["git", "rev-parse", "HEAD"]).decode().strip()
    if sha == head:
        return True
    exists = subprocess.run(
        ["git", "cat-file", "-e", f"{sha}^{{commit}}"],
        cwd=WORKSPACE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=30,
    )
    if exists.returncode != 0:
        env = os.environ.copy()
        credentials = base64.b64encode(
            f"x-access-token:{os.environ.get('GH_TOKEN', '')}".encode()
        ).decode()
        env.update(
            {
                "GIT_CONFIG_COUNT": "1",
                "GIT_CONFIG_KEY_0": "http.https://github.com/.extraheader",
                "GIT_CONFIG_VALUE_0": f"AUTHORIZATION: basic {credentials}",
                "GIT_TERMINAL_PROMPT": "0",
            }
        )
        shallow = command(["git", "rev-parse", "--is-shallow-repository"]).strip() == b"true"
        command(
            [
                "git",
                "fetch",
                "--quiet",
                "--no-tags",
                *(["--depth=1"] if shallow else []),
                "origin",
                sha,
            ],
            timeout=120,
            env=env,
        )
    inputs, specs = input_specs()
    other = json.loads(command(["git", "show", f"{sha}:turbo.json"]))
    if other["tasks"]["@brr/asset-pipeline#build"]["inputs"] != inputs:
        return False
    changed = command(
        [
            "git",
            "diff",
            "--no-ext-diff",
            "--no-renames",
            "--name-only",
            "-z",
            head,
            sha,
            "--",
            *specs,
            ":(top,literal)pnpm-lock.yaml",
        ]
    )
    return not changed


def active_producers():
    active = {}
    compared = {}
    for workflow in PRODUCERS:
        try:
            runs = api(
                f"actions/workflows/{workflow}/runs?branch=main&status=in_progress&per_page=20"
            )["workflow_runs"]
            for run in runs:
                if not trusted(run):
                    continue
                jobs = bundle_jobs(run["id"])
                if not any(job.get("status") == "in_progress" for job in jobs):
                    continue
                sha = run["head_sha"]
                if sha not in compared:
                    try:
                        compared[sha] = same_inputs(sha)
                    except Exception as error:
                        warn(f"could not compare commit {sha}: {error}")
                        compared[sha] = False
                if compared[sha]:
                    active[int(run["id"])] = run
        except Exception as error:
            warn(f"could not look for active {workflow} builds: {error}")
    return active


def safe_name(name):
    parts = name.split("/")
    require(
        name
        and not name.startswith("/")
        and "\\" not in name
        and not any(ord(char) < 32 for char in name)
        and all(part not in ("", ".", "..") for part in parts),
        f"unsafe path {name!r}",
    )
    return name


def verify_archive(archive, staging, artifact, input_key, lockfile):
    require(archive.stat().st_size == artifact["size_in_bytes"], "artifact size differs")
    require(
        artifact.get("digest") == f"sha256:{file_hash(archive)}",
        "artifact digest differs or is missing",
    )
    files = {}
    seen = set()
    with zipfile.ZipFile(archive) as zipped:
        for entry in zipped.infolist():
            original = entry.orig_filename
            directory = entry.is_dir()
            name = safe_name(original[:-1] if directory else original)
            require(name not in seen, f"duplicate archive entry {name}")
            seen.add(name)
            mode = entry.external_attr >> 16
            kind = stat.S_IFMT(mode)
            target = staging / name
            if directory:
                require(
                    kind in (0, stat.S_IFDIR)
                    and (
                        name in ("dist", "dist/bundle", "fixture-bundle")
                        or name.startswith(("dist/bundle/", "fixture-bundle/"))
                    ),
                    f"unexpected archive directory {name}",
                )
                target.mkdir(parents=True, exist_ok=True)
                continue
            require(
                kind in (0, stat.S_IFREG)
                and (name == HASH_LIST or name.startswith(("dist/bundle/", "fixture-bundle/"))),
                f"unexpected archive entry {name}",
            )
            target.parent.mkdir(parents=True, exist_ok=True)
            with zipped.open(entry) as source, open(target, "xb") as output:
                shutil.copyfileobj(source, output, 1024 * 1024)
            files[name] = file_hash(target)

    require(HASH_LIST in files, "artifact has no hash list")
    del files[HASH_LIST]
    expected = {}
    for line in (staging / HASH_LIST).read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        require(match is not None, "invalid hash list")
        digest, name = match.groups()
        safe_name(name)
        require(name not in expected, f"duplicate hash list entry {name}")
        expected[name] = digest
    require(files == expected, "artifact files do not match their hash list")

    bundle = staging / "dist/bundle"
    recorded = json.loads((bundle / "build-key.json").read_text())
    require(
        recorded == {"inputKey": input_key, "lockfileSha256": lockfile},
        "artifact was built from different inputs",
    )
    manifest = f"manifest.{input_key}.json"
    for lod in LODS:
        directory = bundle / lod
        require(
            (directory / "manifest.json").is_file()
            and (directory / manifest).is_file()
            and (directory / "manifest.json").read_bytes() == (directory / manifest).read_bytes(),
            f"{lod} manifest is missing or inconsistent",
        )
    require(
        (staging / "fixture-bundle/standard/manifest.json").is_file(),
        "fixture bundle manifest is missing",
    )
    for name, digest in files.items():
        parts = name.split("/")
        if len(parts) >= 4 and parts[:2] == ["dist", "bundle"] and parts[2] in LODS:
            relative = "/".join(parts[3:])
            if relative in ("manifest.json", manifest):
                continue
            extension = PurePosixPath(relative).suffix
            require(
                relative.endswith(f".{digest[:16]}{extension}"),
                f"{name} does not match its content address",
            )
    return len(files)


def remove(path):
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def restore(artifact, input_key, lockfile):
    with tempfile.TemporaryDirectory(
        prefix="deployment-bundle-", dir=os.environ["RUNNER_TEMP"]
    ) as temporary:
        root = Path(temporary)
        archive = root / "artifact.zip"
        staging = root / "files"
        staging.mkdir()
        with open(archive, "wb") as output:
            subprocess.run(
                [
                    "gh",
                    "api",
                    f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/artifacts/{int(artifact['id'])}/zip",
                ],
                check=True,
                stdout=output,
                stderr=subprocess.PIPE,
                timeout=300,
            )
        count = verify_archive(archive, staging, artifact, input_key, lockfile)
        tool = WORKSPACE / "tools/asset-pipeline"
        try:
            for relative in ("dist/bundle", "fixture-bundle"):
                destination = tool / relative
                remove(destination)
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(staging / relative), str(destination))
        except Exception:
            for relative in ("dist/bundle", "fixture-bundle"):
                remove(tool / relative)
            raise
        return count


class Lookup:
    def __init__(self, input_key, lockfile):
        self.input_key = input_key
        self.lockfile = lockfile
        self.key = f"part-bundle-{input_key}-{os.environ['LOCKFILE_HASH']}"
        self.rejected = set()
        self.downloads = 0

    def attempt(self):
        repository_id = str(os.environ["GITHUB_REPOSITORY_ID"])
        candidates = []
        for artifact in pages(
            f"actions/artifacts?name={quote(self.key, safe='')}&sort=created&direction=desc",
            "artifacts",
        ):
            run = artifact.get("workflow_run") or {}
            if (
                artifact.get("name") == self.key
                and artifact.get("expired") is False
                and str(run.get("repository_id")) == repository_id
                and str(run.get("head_repository_id")) == repository_id
                and run.get("head_branch") == "main"
                and run.get("id") is not None
                and artifact.get("id") not in self.rejected
            ):
                candidates.append(artifact)
        candidates.sort(key=lambda artifact: artifact["created_at"], reverse=True)
        for artifact in candidates:
            if self.downloads >= MAX_DOWNLOADS:
                break
            run_id = int(artifact["workflow_run"]["id"])
            try:
                run = api(f"actions/runs/{run_id}")
                if (
                    not trusted(run)
                    or run.get("id") != run_id
                    or run.get("head_sha") != artifact["workflow_run"].get("head_sha")
                ):
                    self.rejected.add(artifact["id"])
                    continue
                jobs = bundle_jobs(run_id, all_attempts=True)
                created = timestamp(artifact["created_at"])
                successful = any(
                    job.get("conclusion") == "success"
                    and job.get("started_at")
                    and job.get("completed_at")
                    and timestamp(job["started_at"]) <= created <= timestamp(job["completed_at"])
                    for job in jobs
                )
                if not successful:
                    if not any(job.get("status") != "completed" for job in jobs):
                        self.rejected.add(artifact["id"])
                    continue
            except Exception as error:
                warn(f"could not verify run {run_id}: {error}")
                continue
            self.downloads += 1
            try:
                count = restore(artifact, self.input_key, self.lockfile)
                return (
                    f"Reused part bundle artifact {artifact['id']} from run {run_id} "
                    f"for `{self.key}`: {count} files verified."
                )
            except Exception as error:
                self.rejected.add(artifact["id"])
                warn(f"artifact {artifact['id']} from run {run_id}: {error}")
        return None


def find_bundle(lookup):
    message = lookup.attempt()
    if message:
        return message
    active = active_producers()
    if not active:
        return lookup.attempt()
    print(
        "Waiting for matching part bundle builds in runs "
        + ", ".join(str(run_id) for run_id in active)
        + ".",
        flush=True,
    )
    deadline = time.monotonic() + MAX_WAIT_SECONDS
    while True:
        try:
            message = lookup.attempt()
        except Exception as error:
            warn(f"could not list part bundle artifacts: {error}")
            message = None
        if message:
            return message
        if lookup.downloads >= MAX_DOWNLOADS:
            return None
        for run_id in list(active):
            try:
                jobs = bundle_jobs(run_id)
            except Exception as error:
                warn(f"could not read the jobs of run {run_id}: {error}")
                continue
            if not any(job.get("status") != "completed" for job in jobs):
                del active[run_id]
        if not active:
            return lookup.attempt()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            warn("matching part bundle builds did not finish within the waiting limit")
            return None
        time.sleep(min(POLL_SECONDS, remaining))


def main():
    reused = False
    try:
        require(os.environ.get("GITHUB_REF") == "refs/heads/main", "deployment is not on main")
        _, specs = input_specs()
        untracked = command(
            ["git", "ls-files", "-z", "--others", "--exclude-standard", "--", *specs]
        )
        require(not untracked, "checkout has untracked bundle inputs")
        input_key = command(["node", "tools/asset-pipeline/src/input-key-cli.ts"]).decode().strip()
        require(re.fullmatch(r"[0-9a-f]{16}", input_key), "invalid bundle input key")
        lookup = Lookup(input_key, file_hash(WORKSPACE / "pnpm-lock.yaml"))
        message = find_bundle(lookup)
        reused = message is not None
        if not message:
            message = f"No verified part bundle for `{lookup.key}`; building it."
    except Exception as error:
        message = f"Part bundle not reused: {error}. Building it."
        warn(message)
    print(message, flush=True)
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        output.write(f"reused={'true' if reused else 'false'}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
            summary.write(f"- {message}\n")


if __name__ == "__main__":
    main()
