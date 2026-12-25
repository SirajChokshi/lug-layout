import type { FetchFunction } from "@brr/import";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openBundle } from "./bundle.ts";
import { checkInput } from "./checks.ts";
import { importThroughWorkerPath } from "./import-path.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BUILT_BUNDLE = join(REPO_ROOT, "tools/asset-pipeline/dist/bundle/standard");
const PINNED_LIBRARY = join(REPO_ROOT, ".cache/ldraw");
const LDRAW_PATH = /\/ldraw\/(?<path>.+)$/u;
const HTTP_NOT_FOUND = 404;
const IMPORT_TIMEOUT_MS = 60_000;

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "brr-held-out-checks-"));
  const directory = join(root, "standard");
  await cp(BUILT_BUNDLE, directory, { recursive: true });
  const path = join(directory, "manifest.json");
  const { compiler, ...manifest } = JSON.parse(await readFile(path, "utf8"));
  const { libraryBake: _bake, libraryConnectors: _connectors, ...unpinned } = compiler;
  await writeFile(path, JSON.stringify({ ...manifest, compiler: unpinned }));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const pinnedMirror: FetchFunction = async (url) => {
  const path = LDRAW_PATH.exec(url)?.groups?.["path"];
  const text =
    path === undefined
      ? null
      : await readFile(join(PINNED_LIBRARY, path), "utf8").catch(() => null);
  return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
};

it(
  "passes the connectors check for a plain tile, whose connector records hold only anti-studs",
  async () => {
    const bundle = await openBundle(root, root, root);
    const outcome = await importThroughWorkerPath(bundle, pinnedMirror, {
      name: "my-tile.ldr",
      format: "ldraw",
      bytes: new TextEncoder().encode("0 My tile\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3069b.dat\n"),
    });

    const checks = checkInput(outcome, bundle, new Map());

    expect(checks.drawnInstances).toBe(1);
    expect(checks.outcomes.get("connectors")).toEqual({ kind: "pass" });
  },
  IMPORT_TIMEOUT_MS,
);
