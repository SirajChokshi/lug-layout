import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import type { InputLock } from "./fetch-ldraw.ts";
import { publishDirectory } from "./install-directory.ts";
import { extractLibrary } from "./library/ldraw-library.ts";

export interface TreeSpec {
  readonly kind: "tree";
  readonly target: string;
  readonly files: Readonly<Record<string, string>>;
  readonly manifest: Readonly<Record<string, string>>;
  readonly attachments: ReadonlyArray<string>;
}

export interface LibrarySpec {
  readonly kind: "library";
  readonly target: string;
  readonly archivePath: string;
  readonly lock: InputLock;
}

export type DriverSpec = TreeSpec | LibrarySpec;

const MANIFEST = "manifest.json";

async function listed(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .toSorted();
}

async function readManifest(directory: string): Promise<Record<string, unknown>> {
  const manifest: unknown = JSON.parse(await readFile(join(directory, MANIFEST), "utf8"));
  if (typeof manifest !== "object" || manifest === null)
    throw new Error(`${MANIFEST} is not an object`);
  return { ...manifest };
}

async function buildTree(spec: TreeSpec, out: string): Promise<void> {
  for (const [path, text] of Object.entries(spec.files)) {
    await mkdir(join(out, path, ".."), { recursive: true });
    await writeFile(join(out, path), text);
  }
  await writeFile(join(out, MANIFEST), JSON.stringify(spec.manifest));
  for (const attachment of spec.attachments) {
    const manifest = await readManifest(out);
    await writeFile(join(out, MANIFEST), JSON.stringify({ ...manifest, [attachment]: true }));
  }
}

async function treeProblem(spec: TreeSpec): Promise<string | undefined> {
  const expected = [...Object.keys(spec.files), MANIFEST].toSorted();
  const found = await listed(spec.target);
  if (found.join() !== expected.join())
    return `listing ${found.length} files, not ${expected.length}`;
  for (const [path, text] of Object.entries(spec.files)) {
    if ((await readFile(join(spec.target, path), "utf8")) !== text) return `${path} differs`;
  }
  const manifest = await readManifest(spec.target);
  const missing = spec.attachments.filter((attachment) => !Object.hasOwn(manifest, attachment));
  return missing.length > 0 ? `manifest lacks ${missing.join(", ")}` : undefined;
}

async function libraryProblem(
  target: string,
  files: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  const found = await listed(target);
  if (found.join() !== Object.keys(files).toSorted().join()) return `listing ${found.length} files`;
  for (const [path, sha256] of Object.entries(files)) {
    const actual = createHash("sha256")
      .update(await readFile(join(target, path)))
      .digest("hex");
    if (actual !== sha256) return `${path} differs`;
  }
  return undefined;
}

async function publish(spec: DriverSpec): Promise<() => Promise<string | undefined>> {
  switch (spec.kind) {
    case "tree": {
      await publishDirectory(spec.target, (out) => buildTree(spec, out));
      return () => treeProblem(spec);
    }
    case "library": {
      const { index, problems } = await extractLibrary(spec.archivePath, spec.lock, spec.target);
      if (problems.length > 0) throw new Error(problems.join("; "));
      return () => libraryProblem(spec.target, index.files);
    }
    default: {
      const exhaustive: never = spec;
      throw new Error(`unhandled ${String(exhaustive)}`);
    }
  }
}

async function problemOrThrown(
  check: () => Promise<string | undefined>,
): Promise<string | undefined> {
  return check().catch((error: unknown) => String(error));
}

const specPath = process.argv[2];
if (specPath === undefined) throw new Error("usage: driver <spec.json>");
const spec = JSON.parse(await readFile(specPath, "utf8")) as DriverSpec;
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
process.stdout.write("ready\n");
await lines.next();
const problem = await publish(spec);
process.stdout.write("published\n");
const told = { finish: false };
const finish = lines.next().then(() => {
  told.finish = true;
});
let seen: string | undefined;
while (!told.finish && seen === undefined) seen = await problemOrThrown(problem);
await finish;
seen ??= await problemOrThrown(problem);
if (seen !== undefined) {
  process.stderr.write(`${spec.target}: ${seen}\n`);
  process.exitCode = 1;
}
process.stdin.destroy();
