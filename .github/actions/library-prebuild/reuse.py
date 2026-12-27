import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path, PurePosixPath
from urllib.parse import quote

WORKSPACE = Path(os.environ.get("GITHUB_WORKSPACE", os.getcwd()))
OUTPUTS = {
    "records": {
        "name": "library-connectors",
        "prefix": "library-connector-records-",
        "parent": "tools/asset-pipeline/dist",
    },
    "bake": {
        "name": "library-bake",
        "prefix": "library-bake-pinned-",
        "parent": ".cache",
    },
}
PRODUCERS = {
    ".github/workflows/ci.yml": "library-prebuild",
    ".github/workflows/pr.yml": "inputs",
}
ADDRESSED = re.compile(r"^.+\.([0-9a-f]{16})\.[a-z0-9]+$")
RUN_CACHE = {}
RUN_LOCK = threading.Lock()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def api(path):
    repo = os.environ["GITHUB_REPOSITORY"]
    result = subprocess.run(
        ["gh", "api", f"repos/{repo}/{path}"],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=60,
    )
    return json.loads(result.stdout)


def pages(path, field):
    separator = "&" if "?" in path else "?"
    for page in range(1, 11):
        items = api(f"{path}{separator}per_page=100&page={page}")[field]
        yield from items
        if len(items) < 100:
            return


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def producer(run_id):
    with RUN_LOCK:
        if run_id in RUN_CACHE:
            return RUN_CACHE[run_id]
        run = api(f"actions/runs/{int(run_id)}")
        repository = os.environ["GITHUB_REPOSITORY"]
        repository_id = str(os.environ["GITHUB_REPOSITORY_ID"])
        trusted = (
            (run.get("repository") or {}).get("full_name", "").lower() == repository.lower()
            and str((run.get("repository") or {}).get("id")) == repository_id
            and str((run.get("head_repository") or {}).get("id")) == repository_id
            and run.get("path", "").split("@")[0] in PRODUCERS
            and run.get("event") in ("push", "schedule", "workflow_dispatch", "pull_request")
        )
        main_only = (
            os.environ.get("GITHUB_REF") == "refs/heads/main"
            or os.environ.get("SAVE_CACHES") == "true"
        )
        if main_only:
            trusted = trusted and run.get("head_branch") == "main" and run.get("event") in (
                "push",
                "schedule",
                "workflow_dispatch",
            )
        jobs = []
        if trusted:
            name = PRODUCERS[run["path"].split("@")[0]]
            jobs = [
                job
                for job in pages(f"actions/runs/{int(run_id)}/jobs?filter=all", "jobs")
                if job.get("name") == name and job.get("conclusion") == "success"
            ]
        RUN_CACHE[run_id] = (run, jobs)
        return run, jobs


def safe_path(name):
    require(isinstance(name, str) and name != "", "empty or invalid path")
    parts = name.split("/")
    require(
        not name.startswith("/")
        and "\\" not in name
        and "\x00" not in name
        and all(part not in ("", ".", "..") for part in parts),
        f"unsafe path {name!r}",
    )
    return name


def extract(archive, destination, name):
    subprocess.run(
        [
            "bash",
            "-o",
            "pipefail",
            "-c",
            'zstd -dc -- "$1" | tar --no-same-owner --no-same-permissions --keep-old-files -C "$2" -xf -',
            "extract",
            str(archive),
            str(destination),
        ],
        check=True,
        timeout=300,
    )
    require([entry.name for entry in destination.iterdir()] == [name], "unexpected archive root")
    root = destination / name
    require(root.is_dir() and not root.is_symlink(), f"{name} is not a directory")
    for directory, dirs, files in os.walk(root):
        for entry in dirs + files:
            path = Path(directory) / entry
            info = path.lstat()
            require(
                stat.S_ISDIR(info.st_mode)
                or (stat.S_ISREG(info.st_mode) and info.st_nlink == 1),
                f"archive entry is not a regular file or directory: {path.relative_to(destination)}",
            )


def verify(root, name, pin):
    expected = set()

    def read(file, full_digest=None):
        safe_path(file)
        path = root / file
        require(path.is_file() and not path.is_symlink(), f"missing file {file}")
        data = path.read_bytes()
        digest = sha256(data)
        if full_digest is not None:
            require(digest == full_digest, f"{file} does not match its SHA-256")
        if file != f"{name}.json":
            match = ADDRESSED.match(PurePosixPath(file).name)
            require(
                match is not None and digest.startswith(match.group(1)),
                f"{file} does not match its content address",
            )
        expected.add(file)
        return data

    index_file = f"{name}.json"
    require(pin["index"]["file"] == index_file, "unexpected pinned index name")
    index_digest = pin["index"]["sha256"]
    index_bytes = read(index_file, index_digest)
    read(f"{name}.{index_digest[:16]}.json", index_digest)
    index = json.loads(index_bytes)

    if name == "library-bake":
        records = set()
        for bucket_file in index["buckets"]:
            bucket = json.loads(read(bucket_file))
            for part_id, part in bucket["parts"].items():
                records.add(part_id)
                read(part["record"])
                read(part["glb"])
                if "glyph" in part:
                    read(part["glyph"])
            if "rollingDiagnostics" in bucket:
                diagnostics = bucket["rollingDiagnostics"]
                read(diagnostics["file"], diagnostics["sha256"])
        require(
            len(records) == pin["records"]
            and len(index["failed"]) == pin["failed"]
            and len(records) + len(index["failed"]) == pin["parts"],
            "library bake counts differ from the pin",
        )
    else:
        for package in ("connectivity", "connectors"):
            package_index = json.loads(read(index[package]["file"]))
            count = 0
            for entry in package_index["parts"].values():
                if entry is not None:
                    read(entry["file"])
                    count += 1
            require(count == pin["records"][package], f"{package} count differs from the pin")

    for pack in index.get("packs", []):
        read(pack["file"])

    actual_files = set()
    actual_directories = set()
    for directory, dirs, files in os.walk(root):
        for entry in dirs:
            actual_directories.add((Path(directory) / entry).relative_to(root).as_posix())
        for entry in files:
            actual_files.add((Path(directory) / entry).relative_to(root).as_posix())
    require(actual_files == expected, "archive contains files not named by the pinned index")

    allowed_directories = set()
    for file in expected:
        for parent in PurePosixPath(file).parents:
            if str(parent) != ".":
                allowed_directories.add(str(parent))
    if name == "library-bake":
        allowed_directories.update(("buckets", "rolling-diagnostics"))
    else:
        allowed_directories.update(("connectivity", "connectors"))
    require(
        actual_directories <= allowed_directories,
        "archive contains directories not named by the pinned index",
    )
    return len(expected)


def warn(key, message):
    clean = str(message).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"::warning title=Library artifact not reused::{key}: {clean}", flush=True)


def restore(kind, key, artifact, pin):
    output = OUTPUTS[kind]
    name = output["name"]
    temp = Path(os.environ["RUNNER_TEMP"])
    with tempfile.TemporaryDirectory(prefix=f"reuse-{name}-", dir=temp) as temporary:
        staging = Path(temporary)
        downloaded = staging / "artifact.zip"
        with open(downloaded, "wb") as file:
            subprocess.run(
                [
                    "gh",
                    "api",
                    f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/artifacts/{int(artifact['id'])}/zip",
                ],
                check=True,
                stdout=file,
                stderr=subprocess.PIPE,
                timeout=300,
            )
        require(downloaded.stat().st_size == artifact["size_in_bytes"], "artifact size differs")
        digest = hashlib.sha256()
        with open(downloaded, "rb") as file:
            for chunk in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(chunk)
        require(
            artifact.get("digest") == f"sha256:{digest.hexdigest()}",
            "artifact digest differs or is missing",
        )
        archive = staging / f"{name}.tar.zst"
        with zipfile.ZipFile(downloaded) as zipped:
            entries = zipped.infolist()
            require(
                len(entries) == 1 and entries[0].filename == archive.name,
                "artifact does not contain exactly the expected archive",
            )
            mode = entries[0].external_attr >> 16
            require(not stat.S_ISLNK(mode), "artifact archive is a symbolic link")
            with zipped.open(entries[0]) as source, open(archive, "wb") as target:
                shutil.copyfileobj(source, target, 1024 * 1024)
        downloaded.unlink()

        extracted = staging / "extracted"
        extracted.mkdir()
        extract(archive, extracted, name)
        count = verify(extracted / name, name, pin)

        destination = WORKSPACE / output["parent"] / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        if destination.is_symlink() or destination.is_file():
            destination.unlink()
        elif destination.exists():
            shutil.rmtree(destination)
        shutil.move(str(extracted / name), str(destination))
        shutil.move(str(archive), str(temp / archive.name))
        run_id = artifact["workflow_run"]["id"]
        message = (
            f"Reused {key} from artifact {artifact['id']} of run {run_id}: "
            f"{count} files match the pinned index {pin['index']['sha256']}."
        )
        print(message, flush=True)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
                summary.write(f"- {message}\n")


def reuse(kind, key):
    output = OUTPUTS[kind]
    try:
        pin_bytes = (WORKSPACE / "tools/asset-pipeline" / f"{output['name']}.json").read_bytes()
        expected_key = output["prefix"] + sha256(hashlib.sha256(pin_bytes).digest())
        require(key == expected_key, "cache key does not match the checked-out pin")
        pin = json.loads(pin_bytes)
        repository_id = str(os.environ["GITHUB_REPOSITORY_ID"])
        candidates = []
        main_only = (
            os.environ.get("GITHUB_REF") == "refs/heads/main"
            or os.environ.get("SAVE_CACHES") == "true"
        )
        for artifact in pages(f"actions/artifacts?name={quote(key, safe='')}", "artifacts"):
            run = artifact.get("workflow_run") or {}
            if (
                artifact.get("name") == key
                and not artifact.get("expired", True)
                and str(run.get("repository_id")) == repository_id
                and str(run.get("head_repository_id")) == repository_id
                and run.get("id") is not None
                and (not main_only or run.get("head_branch") == "main")
            ):
                candidates.append(artifact)
        candidates.sort(
            key=lambda artifact: (
                artifact["workflow_run"].get("head_branch") == "main",
                artifact["created_at"],
            ),
            reverse=True,
        )
        downloads = 0
        for artifact in candidates[:10]:
            run_id = artifact["workflow_run"]["id"]
            try:
                _, jobs = producer(run_id)
            except Exception as error:
                warn(key, f"could not read run {run_id}: {error}")
                continue
            created = timestamp(artifact["created_at"])
            if not any(
                job.get("started_at")
                and job.get("completed_at")
                and timestamp(job["started_at"]) <= created <= timestamp(job["completed_at"])
                for job in jobs
            ):
                print(
                    f"Skipping artifact {artifact['id']} from run {run_id}: "
                    "no successful trusted producer job.",
                    flush=True,
                )
                continue
            downloads += 1
            try:
                restore(kind, key, artifact, pin)
                return True
            except Exception as error:
                warn(key, f"artifact {artifact['id']} from run {run_id}: {error}")
            if downloads >= 3:
                break
        print(f"No reusable artifact for {key}; building it.", flush=True)
    except Exception as error:
        warn(key, f"{error}; building it.")
    return False


def main():
    requested = [
        (kind, os.environ[f"{kind.upper()}_KEY"])
        for kind in OUTPUTS
        if os.environ.get(f"{kind.upper()}_KEY")
    ]
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda item: (item[0], reuse(*item)), requested))
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        for kind, reused in results:
            output.write(f"{kind}={'true' if reused else 'false'}\n")


if __name__ == "__main__":
    main()
