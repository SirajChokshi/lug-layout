import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { raceDrivers } from "./concurrent-publish.test-support.ts";
import { publishDirectory } from "./install-directory.ts";

const RACERS = 4;
const RACE_TIMEOUT_MS = 60_000;
const BUILT = { "a.txt": "new a", "nested/b.txt": "new b" };
const STALE = { "a.txt": "old a", "gone.txt": "old" };
const OWNER_ID = "00000000-0000-4000-8000-000000000001";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "brr-install-"));
  roots.push(root);
  return root;
}

async function writeTree(directory: string, files: Readonly<Record<string, string>>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(directory, path, ".."), { recursive: true });
    await writeFile(join(directory, path), text);
  }
}

async function treeOf(directory: string): Promise<Record<string, string>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return Object.fromEntries(
    await Promise.all(
      files.map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        return [relative(directory, path), await readFile(path, "utf8")] as const;
      }),
    ),
  );
}

function exitedPid(): number {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  if (pid === undefined) throw new Error("could not start node");
  return pid;
}

describe("publishDirectory", () => {
  it.each([
    ["nothing", async () => undefined],
    ["a stale tree", (target: string) => writeTree(target, STALE)],
    [
      "a symlink to another tree",
      async (target: string) => {
        await writeTree(`${target}-elsewhere`, STALE);
        await symlink(`${target}-elsewhere`, target);
      },
    ],
  ])("installs the built tree in place of %s and leaves no staging behind", async (_, occupy) => {
    const root = await scratch();
    const target = join(root, "tree");
    await occupy(target);
    const others = (await readdir(root)).filter((entry) => entry !== "tree");

    const built = await publishDirectory(target, async (staging) => {
      await writeTree(staging, BUILT);
      return "built";
    });

    expect({
      built,
      directory: (await lstat(target)).isDirectory(),
      tree: await treeOf(target),
      root: (await readdir(root)).toSorted(),
    }).toEqual({
      built: "built",
      directory: true,
      tree: BUILT,
      root: [...others, "tree"].toSorted(),
    });
  });

  it("keeps an identical tree where it is", async () => {
    const target = join(await scratch(), "tree");
    await publishDirectory(target, (staging) => writeTree(staging, BUILT));
    const before = await lstat(target);

    await publishDirectory(target, (staging) => writeTree(staging, BUILT));

    expect({ inode: (await lstat(target)).ino, tree: await treeOf(target) }).toEqual({
      inode: before.ino,
      tree: BUILT,
    });
  });

  it("leaves the target as it was and removes its staging when the build fails", async () => {
    const root = await scratch();
    const target = join(root, "tree");
    await writeTree(target, STALE);

    const failed = publishDirectory(target, async (staging) => {
      await writeTree(staging, BUILT);
      throw new Error("build failed");
    });

    await expect(failed).rejects.toThrow("build failed");
    expect({ tree: await treeOf(target), root: await readdir(root) }).toEqual({
      tree: STALE,
      root: ["tree"],
    });
  });

  it("removes the staging and retired trees an exited run left, and keeps a running run's", async () => {
    const root = await scratch();
    const target = join(root, "tree");
    const exited = exitedPid();
    const abandoned = [
      `.tree.${exited}.${OWNER_ID}.staging`,
      `.tree.${exited}.${OWNER_ID}.retired`,
    ];
    const running = `.tree.${process.pid}.${OWNER_ID}.staging`;
    const otherTarget = `.other.${exited}.${OWNER_ID}.staging`;
    for (const name of [...abandoned, running, otherTarget]) {
      await writeTree(join(root, name), STALE);
    }

    await publishDirectory(target, (staging) => writeTree(staging, BUILT));

    expect((await readdir(root)).toSorted()).toEqual([otherTarget, running, "tree"].toSorted());
  });

  it(
    "never shows a reader a missing or partial tree while processes released together rebuild a stale one",
    async () => {
      const root = await scratch();
      const target = join(root, "bundle");
      await writeTree(target, { ...STALE, "manifest.json": JSON.stringify({ old: true }) });
      const files = Object.fromEntries(
        Array.from({ length: 400 }, (_, index) => [
          `parts/${index}.glb`,
          `part ${index} `.repeat(200),
        ]),
      );
      const manifest = Object.fromEntries(
        Array.from({ length: 5000 }, (_, index) => [`part-${index}`, `parts/${index}.glb`]),
      );
      const attachments = Array.from({ length: 15 }, (_, index) => `attachment-${index}`);

      const exits = await raceDrivers(
        { kind: "tree", target, files, manifest, attachments },
        RACERS,
      );

      expect({
        exits,
        root: await readdir(root),
        manifest: Object.keys(JSON.parse(await readFile(join(target, "manifest.json"), "utf8"))),
      }).toEqual({
        exits: Array.from({ length: RACERS }, () => ({ code: 0, stderr: "" })),
        root: ["bundle"],
        manifest: [...Object.keys(manifest), ...attachments],
      });
    },
    RACE_TIMEOUT_MS,
  );
});
