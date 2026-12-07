import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { writeFileAtomically } from "./write-file-atomically.ts";

const WRITERS = 8;
const CONTENT_BYTES = 1 << 20;

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "brr-atomic-"));
  roots.push(root);
  return root;
}

it("never lets a reader see part of a file while writers replace it at once, and leaves only the file", async () => {
  const root = await scratch();
  const target = join(root, "nested", "build-key.json");
  const contents = Array.from({ length: WRITERS }, (_, writer) =>
    Buffer.alloc(CONTENT_BYTES, writer + 1),
  );
  await writeFileAtomically(target, Buffer.alloc(CONTENT_BYTES, 0));
  const reads: Buffer[] = [];
  const writing = { again: true };
  const reader = (async () => {
    while (writing.again) reads.push(await readFile(target));
  })();

  await Promise.all(contents.map((content) => writeFileAtomically(target, content)));
  writing.again = false;
  await reader;

  const whole = new Set([0, ...contents.map((_, writer) => writer + 1)]);
  const final = await readFile(target);
  expect({
    partial: reads.filter(
      (read) => read.length !== CONTENT_BYTES || !read.every((b) => b === read[0]),
    ).length,
    foreign: reads.filter((read) => !whole.has(read[0] ?? -1)).length,
    final: contents.some((content) => content.equals(final)),
    files: await readdir(join(root, "nested")),
  }).toEqual({ partial: 0, foreign: 0, final: true, files: ["build-key.json"] });
});

it("removes its staged file and leaves the target alone when the rename fails", async () => {
  const root = await scratch();
  const target = join(root, "occupied");
  await mkdir(target);
  await writeFile(join(target, "inside.txt"), "kept");

  await expect(writeFileAtomically(target, "replacement")).rejects.toThrow("EISDIR");

  expect({ root: await readdir(root), inside: await readdir(target) }).toEqual({
    root: ["occupied"],
    inside: ["inside.txt"],
  });
});
