import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { LdrawLibrary } from "./library.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("answers a reference that two files differing only in case could serve from the one whose name's bytes sort first, whichever was written first", async () => {
  const root = await mkdtemp(join(tmpdir(), "brr-ldraw-library-"));
  roots.push(root);
  await mkdir(join(root, "parts"));
  const pairs = Array.from({ length: 4 }, (_, n) => [`case${n}.dat`, `CASE${n}.dat`] as const);
  for (const [n, pair] of pairs.entries()) {
    const writtenFirstToLast = n % 2 === 0 ? pair : pair.toReversed();
    for (const name of writtenFirstToLast) {
      await writeFile(join(root, "parts", name), `0 ${name}\n`);
    }
  }

  const library = new LdrawLibrary([root]);

  expect(pairs.map(([lower]) => library.load(lower)?.header.title)).toEqual([
    "CASE0.dat",
    "CASE1.dat",
    "CASE2.dat",
    "CASE3.dat",
  ]);
});
