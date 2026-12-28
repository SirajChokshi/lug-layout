import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, expect, it } from "vitest";
import { assembleLibraryBake } from "./assemble.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const binary = join(repoRoot, "target", "release", "library-bake");
const roots: string[] = [];

const SOURCE = {
  kind: "github-mirror",
  repo: "kulits/ldraw-parts",
  commit: "c0ffee",
  root: "ldraw",
} as const;
const OPTIONS = {
  studPrimitives: ["stud.dat"],
  unofficialAllowlist: [],
  primitives: { source: SOURCE, license: "CC BY 4.0", primitives: [] },
};

function cube(size: number): string {
  const s = size;
  return [
    `4 16 0 0 0 ${s} 0 0 ${s} 0 ${s} 0 0 ${s}`,
    `4 16 0 ${s} 0 0 ${s} ${s} ${s} ${s} ${s} ${s} ${s} 0`,
    `4 16 0 0 0 0 ${s} 0 ${s} ${s} 0 ${s} 0 0`,
    `4 16 0 0 ${s} ${s} 0 ${s} ${s} ${s} ${s} 0 ${s} ${s}`,
    `4 16 0 0 0 0 0 ${s} 0 ${s} ${s} 0 ${s} 0`,
    `4 16 ${s} 0 0 ${s} ${s} 0 ${s} ${s} ${s} ${s} 0 ${s}`,
    "",
  ].join("\n");
}

function stud(): string {
  const lines: string[] = [];
  for (let i = 0; i < 16; i++) {
    const a = (2 * Math.PI * i) / 16;
    const b = (2 * Math.PI * (i + 1)) / 16;
    const [x1, z1, x2, z2] = [
      6 * Math.cos(a),
      6 * Math.sin(a),
      6 * Math.cos(b),
      6 * Math.sin(b),
    ].map((v) => v.toFixed(6)) as [string, string, string, string];
    lines.push(
      `4 16 ${x1} 0 ${z1} ${x2} 0 ${z2} ${x2} -4 ${z2} ${x1} -4 ${z1}`,
      `3 16 0 0 0 ${x2} 0 ${z2} ${x1} 0 ${z1}`,
      `3 16 0 -4 0 ${x1} -4 ${z1} ${x2} -4 ${z2}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

beforeAll(() => {
  const result = spawnSync(
    "cargo",
    ["build", "--release", "--quiet", "-p", "brick-compile-cli", "--bin", "library-bake"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  if (result.status !== 0) throw new Error("building library-bake failed");
}, 120_000);

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tree(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    result[path.slice(root.length + 1)] = (await readFile(path)).toString("base64");
  }
  return result;
}

it("reuses verified parts, rebuilds changed dependencies and damaged outputs, and matches a fresh bake", async () => {
  const root = await mkdtemp(join(tmpdir(), "library-bake-parts-"));
  roots.push(root);
  const lib = join(root, "lib");
  const out = join(root, "out");
  const manifest = join(root, "manifest");
  await put(join(lib, "p", "stud.dat"), stud());
  await put(join(lib, "p", "cube.dat"), cube(10));
  await put(join(lib, "parts", "a.dat"), "0 A\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 cube.dat\n");
  await put(join(lib, "parts", "b.dat"), `0 B\n${cube(12)}`);
  await put(join(lib, "parts", "c.dat"), "0 C\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 missing.dat\n");
  await put(join(root, "palette.json"), JSON.stringify({ unofficialAllowlist: [] }));
  await put(
    join(root, "primitives.json"),
    JSON.stringify({ primitives: [{ file: "p/stud.dat", stud: true }] }),
  );
  await put(join(root, "LDConfig.ldr"), "0 !COLOUR Red CODE 4 VALUE #C91A09 EDGE #333333\n");

  let run = 0;
  const bake = async (cached: boolean, executable = binary): Promise<number> => {
    const build = join(root, `build-${run++}`);
    await mkdir(build);
    const result = spawnSync(
      executable,
      [
        "--ldraw",
        lib,
        "--palette",
        join(root, "palette.json"),
        "--primitives",
        join(root, "primitives.json"),
        "--ldconfig",
        join(root, "LDConfig.ldr"),
        "--out",
        build,
        "--threads",
        "2",
        ...(cached ? ["--cache", manifest, "--previous", out] : []),
      ],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(result.stderr);
    const pin = await assembleLibraryBake({
      build,
      out,
      source: SOURCE,
      options: OPTIONS,
      packs: { town: { parts: ["ldraw:a", "ldraw:b"], outsideBundle: ["ldraw:b"] } },
    });
    expect(pin.parts).toBe((await readdir(join(lib, "parts"))).length);
    if (!cached) return 0;
    await copyFile(join(build, "part-cache"), manifest);
    const match = /reused (\d+) of \d+ parts/u.exec(result.stderr);
    if (match === null) throw new Error(result.stderr);
    return Number(match[1]);
  };

  const expectFresh = async (): Promise<void> => {
    const cached = await tree(out);
    await bake(false);
    expect(await tree(out)).toEqual(cached);
  };

  expect(await bake(true)).toBe(0);
  expect(await bake(true)).toBe(3);

  await put(join(lib, "p", "cube.dat"), cube(14));
  expect(await bake(true)).toBe(2);
  await expectFresh();

  await put(join(lib, "p", "missing.dat"), cube(8));
  expect(await bake(true)).toBe(2);
  await expectFresh();

  await put(join(lib, "parts", "cube.dat"), cube(16));
  expect(await bake(true)).toBe(2);
  await expectFresh();

  const records = await readdir(join(out, "records"));
  const record = records.find((name) => name.startsWith("b."));
  if (record === undefined) throw new Error("missing record for b");
  await rm(join(out, "records", record));
  await writeFile(join(out, "records", record), "damaged");
  expect(await bake(true)).toBe(3);
  await expectFresh();

  await put(join(root, "LDConfig.ldr"), "0 !COLOUR Red CODE 4 VALUE #FF0000 EDGE #333333\n");
  expect(await bake(true)).toBe(0);
  await expectFresh();

  const other = join(root, "library-bake-other");
  await copyFile(binary, other);
  await writeFile(other, Buffer.concat([await readFile(other), Buffer.from([0])]), {
    mode: 0o755,
  });
  expect(await bake(true, other)).toBe(0);

  await writeFile(manifest, "damaged");
  expect(await bake(true)).toBe(0);

  await rm(join(lib, "parts", "b.dat"));
  await put(join(lib, "parts", "d.dat"), `0 D\n${cube(20)}`);
  expect(await bake(true)).toBe(3);
  await expectFresh();
}, 120_000);
