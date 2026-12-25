import { lstat, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { InputLock } from "../fetch-ldraw.ts";
import { sha256Hex, type ObjectStore } from "../r2.ts";
import {
  extractLibrary,
  uploadLibrary,
  verifyServedLibrary,
  type ObjectReader,
} from "./ldraw-library.ts";
import { tarGz } from "../catalog/tar-gz.test-support.ts";
import { scratchOfChild, type ChildEnding } from "../catalog/scratch-owner.test-support.ts";

const CA_LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";
const NON_CA_LICENSE = "0 !LICENSE Not redistributable : see NonCAreadme.txt";
const SOURCE = {
  kind: "github-mirror" as const,
  repo: "owner/library",
  commit: "c0ffee",
  root: "ldraw",
};
const TOP = "library-c0ffee";
const ARCHIVE_FILE = "library.tar.gz";
const PARTS_IN_A_RACE = 2000;
const RACING_EXTRACTIONS = 3;
const EXTRACTED_TREE = new URL("../catalog/extracted-tree.ts", import.meta.url).href;

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

function ldrawFile(name: string, license = CA_LICENSE, org = "Part"): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: Test",
    `0 !LDRAW_ORG ${org}`,
    license,
    "",
  ].join("\r\n");
}

const BRICK = ldrawFile("3001.dat");
const STUD = ldrawFile("stud.dat", CA_LICENSE, "Primitive");
const LDCONFIG = "0 LDraw.org Configuration File\n";
const LIBRARY: Readonly<Record<string, string>> = {
  "parts/3001.dat": BRICK,
  "parts/s/3001s01.dat": ldrawFile("s\\3001s01.dat", CA_LICENSE, "Subpart"),
  "p/stud.dat": STUD,
  "p/8/stud.dat": ldrawFile("8\\stud.dat", CA_LICENSE, "8_Primitive"),
  "CAlicense4.txt": "Creative Commons Attribution 4.0\n",
  "LDConfig.ldr": LDCONFIG,
  "models/car.ldr": "0 Car\n",
  "parts/textures/39266b.png": "png",
  "mklist.exe": "MZ",
};
const OUTSIDE_ROOT: Readonly<Record<string, string>> = { "README.md": "# mirror\n" };
const PUBLISHED = [
  "CAlicense4.txt",
  "p/8/stud.dat",
  "p/stud.dat",
  "parts/3001.dat",
  "parts/s/3001s01.dat",
];

function archiveOf(library: Readonly<Record<string, string>>): Uint8Array {
  return tarGz(
    Object.fromEntries([
      ...Object.entries(OUTSIDE_ROOT).map(([path, text]) => [`${TOP}/${path}`, text]),
      ...Object.entries(library).map(([path, text]) => [`${TOP}/${SOURCE.root}/${path}`, text]),
    ]),
  );
}

function lockFor(archive: Uint8Array, pinned: Readonly<Record<string, string>>): InputLock {
  return {
    source: SOURCE,
    files: Object.fromEntries(
      Object.entries(pinned).map(([path, text]) => [path, sha256Hex(text)]),
    ),
    catalog: {
      "ldraw-library": {
        use: "crosswalk",
        source: { ...SOURCE, kind: "github-archive" },
        files: { [ARCHIVE_FILE]: sha256Hex(archive) },
      },
    },
  };
}

class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, { body: Uint8Array; headers: Record<string, string> }>();
  readonly order: string[] = [];

  async has(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  async put(key: string, body: Uint8Array, headers: Readonly<Record<string, string>>) {
    this.objects.set(key, { body, headers: { ...headers } });
    this.order.push(key);
  }

  readonly read: ObjectReader = async (key) => this.objects.get(key)?.body;
}

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function workspace(archive: Uint8Array): Promise<{ archivePath: string; out: string }> {
  const directory = await mkdtemp(join(tmpdir(), "ldraw-library-"));
  directories.push(directory);
  const archivePath = join(directory, ARCHIVE_FILE);
  await writeFile(archivePath, archive);
  return { archivePath, out: join(directory, "extracted") };
}

async function published(
  library: Readonly<Record<string, string>>,
  pinned: Readonly<Record<string, string>>,
) {
  const archive = archiveOf(library);
  const lock = lockFor(archive, pinned);
  const { archivePath, out } = await workspace(archive);
  const { index, problems } = await extractLibrary(archivePath, lock, out);
  expect(problems).toEqual([]);
  const store = new MemoryStore();
  await uploadLibrary(store, index, out, "gzip");
  return { store, lock, index, out };
}

describe("LDraw library publishing", () => {
  it("publishes parts/ and p/ files and the root license texts at the GitHub raw paths, index last, and verifies what it served", async () => {
    const { store, lock } = await published(LIBRARY, {
      "parts/3001.dat": BRICK,
      "LDConfig.ldr": LDCONFIG,
    });

    const prefix = "owner/library/c0ffee/ldraw/";
    const indexKey = "index/owner/library/c0ffee/ldraw.v1.json";
    expect([...store.objects.keys()].toSorted()).toEqual(
      [indexKey, ...PUBLISHED.map((path) => prefix + path)].toSorted(),
    );
    expect(store.order.at(-1)).toBe(indexKey);
    expect(store.objects.get(`${prefix}parts/3001.dat`)?.headers).toEqual({
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    expect(new TextDecoder().decode(store.objects.get(`${prefix}p/stud.dat`)?.body)).toBe(STUD);
    expect(await verifyServedLibrary(store.read, lock, "all")).toEqual([]);
  });

  it("lists the index's files in code-point order, so a capitalised root text precedes p/ and parts/", async () => {
    const { index } = await published({ ...LIBRARY, "Readme.txt": "LDraw library\n" }, {});

    expect(Object.keys(index.files)).toEqual([
      "CAlicense4.txt",
      "Readme.txt",
      "p/8/stud.dat",
      "p/stud.dat",
      "parts/3001.dat",
      "parts/s/3001s01.dat",
    ]);
  });

  it("uploads nothing again once every object is in the bucket", async () => {
    const { store, index, out } = await published(LIBRARY, {});

    expect(await uploadLibrary(store, index, out, "gzip")).toEqual({
      uploaded: 0,
      present: PUBLISHED.length + 1,
    });
  });

  it("publishes parts whatever licence they name, or none", async () => {
    const { index } = await published(
      {
        ...LIBRARY,
        "parts/nonca.dat": ldrawFile("nonca.dat", NON_CA_LICENSE),
        "p/bare.dat": ldrawFile("bare.dat", "0 no license here"),
      },
      {},
    );

    expect(Object.keys(index.files)).toEqual(
      expect.arrayContaining(["parts/nonca.dat", "p/bare.dat"]),
    );
  });

  it.each([
    {
      name: "a lock-pinned file differs",
      library: LIBRARY,
      pinned: { "parts/3001.dat": "0 something else\n" },
      problem: "parts/3001.dat differs from ldraw.lock.json",
    },
    {
      name: "a lock-pinned file is missing",
      library: LIBRARY,
      pinned: { "parts/9999.dat": "" },
      problem: "ldraw.lock.json pins parts/9999.dat, the archive lacks it",
    },
    {
      name: "a part is unofficial",
      library: {
        ...LIBRARY,
        "parts/u1.dat": ldrawFile("u1.dat", CA_LICENSE, "Unofficial_Part"),
      },
      pinned: {},
      problem: "unofficial file parts/u1.dat",
    },
  ])("refuses to publish when $name", async ({ library, pinned, problem }) => {
    const archive = archiveOf(library);
    const { archivePath, out } = await workspace(archive);

    const { problems } = await extractLibrary(archivePath, lockFor(archive, pinned), out);

    expect(problems).toEqual([problem]);
  });

  it("keeps every extracted file readable while other extractions of the same pinned archive run, and leaves one whole tree when they start together", async () => {
    const parts = Object.fromEntries(
      Array.from({ length: PARTS_IN_A_RACE }, (_, part) => [
        `parts/g${part}.dat`,
        ldrawFile(`g${part}.dat`),
      ]),
    );
    const library = { ...LIBRARY, ...parts };
    const expected = [...PUBLISHED, ...Object.keys(parts)].toSorted();
    const archive = archiveOf(library);
    const lock = lockFor(archive, {});
    const { archivePath, out } = await workspace(archive);
    await extractLibrary(archivePath, lock, out);
    const missing: string[] = [];
    const reading = { again: true };
    const reader = (async () => {
      while (reading.again) {
        for (const path of expected) {
          await readFile(join(out, path)).catch(() => missing.push(path));
        }
      }
    })();
    const following = await Promise.all(
      Array.from({ length: RACING_EXTRACTIONS }, () => extractLibrary(archivePath, lock, out)),
    );
    reading.again = false;
    await reader;
    const fresh = join(dirname(out), "fresh");
    const together = await Promise.all(
      Array.from({ length: RACING_EXTRACTIONS }, () => extractLibrary(archivePath, lock, fresh)),
    );

    expect({
      missing,
      indexed: [...following, ...together].map(({ index }) => Object.keys(index.files).toSorted()),
      fresh: (await readdir(fresh, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => relative(fresh, join(entry.parentPath, entry.name)))
        .toSorted(),
      beside: (await readdir(dirname(out))).filter((entry) => entry.startsWith("fresh")).toSorted(),
    }).toEqual({
      missing: [],
      indexed: Array.from({ length: RACING_EXTRACTIONS * 2 }, () => expected),
      fresh: expected,
      beside: ["fresh", expect.stringMatching(/^fresh-[0-9a-f]+$/u)],
    });
  });

  it("removes the staging an interrupted extraction left beside the library, and keeps a running extraction's", async () => {
    const archive = archiveOf(LIBRARY);
    const { archivePath, out } = await workspace(archive);
    const staging = (ending: ChildEnding) =>
      scratchOfChild(
        [
          `import { archiveTree, stagingFor } from ${JSON.stringify(EXTRACTED_TREE)};`,
          `const staging = await stagingFor(archiveTree(${JSON.stringify(out)}, ${JSON.stringify(sha256Hex(archive))}));`,
        ].join("\n"),
        "staging",
        ending,
      );
    const running = await staging("running");
    const interrupted = await staging("killed");
    try {
      const before = {
        interrupted: await exists(interrupted.path),
        running: await exists(running.path),
      };

      await extractLibrary(archivePath, lockFor(archive, {}), out);

      expect({
        before,
        after: { interrupted: await exists(interrupted.path), running: await exists(running.path) },
        extracted: (await readdir(out)).toSorted(),
      }).toEqual({
        before: { interrupted: true, running: true },
        after: { interrupted: false, running: true },
        extracted: ["CAlicense4.txt", "p", "parts"],
      });
    } finally {
      await running.stop();
    }
  });

  it("refuses an archive whose bytes differ from the lock before extracting anything", async () => {
    const pinnedArchive = archiveOf(LIBRARY);
    const { archivePath, out } = await workspace(archiveOf({ ...LIBRARY, "p/extra.dat": "x" }));

    const { problems } = await extractLibrary(archivePath, lockFor(pinnedArchive, {}), out);

    expect(problems).toEqual([
      expect.stringContaining(`ldraw.lock.json pins ${sha256Hex(pinnedArchive)}`),
    ]);
    await expect(readdir(out)).rejects.toThrow("ENOENT");
  });

  it("reports served objects that differ from the index, and an unpublished library", async () => {
    const { store, lock } = await published(LIBRARY, { "parts/3001.dat": BRICK });
    const tampered = "owner/library/c0ffee/ldraw/p/stud.dat";
    await store.put(tampered, new TextEncoder().encode("0 tampered\n"), {});
    store.objects.delete("owner/library/c0ffee/ldraw/parts/3001.dat");

    expect(await verifyServedLibrary(store.read, lock, "pinned")).toEqual([
      "owner/library/c0ffee/ldraw/parts/3001.dat is not served",
    ]);
    expect(await verifyServedLibrary(store.read, lock, "all")).toEqual([
      "owner/library/c0ffee/ldraw/p/stud.dat differs from its pinned SHA-256",
      "owner/library/c0ffee/ldraw/parts/3001.dat is not served",
    ]);
    expect(await verifyServedLibrary(new MemoryStore().read, lock, "pinned")).toEqual([
      "index/owner/library/c0ffee/ldraw.v1.json is not published",
    ]);
  });
});
