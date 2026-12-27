import {
  CONNECTIVITY_LICENSE,
  CONNECTOR_SOURCE,
  LIBRARY_CONNECTORS_INDEX_FILE,
  contentDigestOf,
  type LibraryConnectorsPin,
} from "@brr/schema/bundle";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as v from "valibot";
import { afterEach, expect, it } from "vitest";
import { contentAddressedName } from "../publish.ts";
import { assembleLibraryConnectors, LIBRARY_CONNECTORS_PIN } from "./assemble.ts";
import { libraryConnectorsPointer, libraryConnectorsPublication } from "./publish.ts";
import {
  movePointer,
  publicationIndexKey,
  pruneUnreferenced,
  uploadPublication,
  verifyServedPointer,
} from "../publication/pinned-publication.ts";
import { liveBundleLibraryConnectorsIndexes } from "../pointer/live-bundles.ts";
import { partBundlePointer } from "../pointer/part-bundle-pointer.ts";
import { sha256Hex, type ObjectStore, type PrunableStore, type StoredObject } from "../r2.ts";
import { CA_LICENSE_LINES } from "../verify/license-audit.ts";

const [PART_LICENSE = ""] = CA_LICENSE_LINES;
const NON_CA_LICENSE = "Not redistributable : see NonCAreadme.txt";
const VOCABULARY = "a".repeat(64);
const RACING_PARTS = 1000;
const ldraw = { kind: "github-mirror" as const, repo: "owner/ldraw", commit: "abc", root: "ldraw" };
const shadow = { kind: "github-archive" as const, repo: "owner/shadow", commit: "def", root: "" };
const directories: string[] = [];

function record(part: string, license: string, tier: number, piece: number) {
  return {
    part,
    license,
    faces: {
      gender: [0],
      source: [tier],
      status: [0],
      caps: [0],
      slide: [false],
      group: [""],
      origin: [0, 0, 0],
      axis: [0],
      sectionStart: [0],
      sectionCount: [1],
      sectionCode: [0],
      sectionSize: [6],
      sectionLength: [8],
      piece: [piece],
    },
    free: { face: [], origin: [], axis: [] },
    unreadable: [],
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function assembled(
  connectivityPiece = 2,
): Promise<{ readonly out: string; readonly pin: LibraryConnectorsPin }> {
  const build = await mkdtemp(join(tmpdir(), "brr-library-build-"));
  const out = await mkdtemp(join(tmpdir(), "brr-library-out-"));
  directories.push(build, out);
  for (const pkg of ["connectivity", "connectors"]) await mkdir(join(build, pkg));
  await writeFile(
    join(build, "connectivity", "3815c01.json"),
    JSON.stringify(
      record("ldraw:3815c01", CONNECTIVITY_LICENSE, CONNECTOR_SOURCE.shadow, connectivityPiece),
    ),
  );
  await writeFile(
    join(build, "connectors", "3815c01.json"),
    JSON.stringify(record("ldraw:3815c01", PART_LICENSE, CONNECTOR_SOURCE.inferred, 1)),
  );
  await writeFile(
    join(build, "connectors", "nonca.json"),
    JSON.stringify(record("ldraw:nonca", NON_CA_LICENSE, CONNECTOR_SOURCE.primitive, 0)),
  );
  const listing = [
    {
      part: "ldraw:3815c01",
      path: "parts/3815c01.dat",
      license: PART_LICENSE,
      connectivity: "connectivity/3815c01.json",
      connectors: "connectors/3815c01.json",
    },
    {
      part: "ldraw:nonca",
      path: "parts/nonca.dat",
      license: NON_CA_LICENSE,
      connectivity: null,
      connectors: "connectors/nonca.json",
    },
  ];
  await writeFile(
    join(build, "parts-0-of-1.jsonl"),
    listing.map((line) => JSON.stringify(line)).join("\n"),
  );

  const pin = await assembleLibraryConnectors({
    build,
    out,
    ldraw,
    shadow,
    sectionVocabulary: VOCABULARY,
    packs: {
      town: {
        parts: ["ldraw:3001", "ldraw:3815c01", "ldraw:gone"],
        outsideBundle: ["ldraw:3815c01", "ldraw:gone"],
      },
    },
  });
  return { out, pin };
}

async function recordsBuild(parts: number): Promise<string> {
  const build = await mkdtemp(join(tmpdir(), "brr-library-build-"));
  directories.push(build);
  for (const pkg of ["connectivity", "connectors"]) await mkdir(join(build, pkg));
  const listing = [];
  for (let part = 0; part < parts; part++) {
    const stem = `p${part}`;
    const id = `ldraw:${stem}`;
    await writeFile(
      join(build, "connectivity", `${stem}.json`),
      JSON.stringify(record(id, CONNECTIVITY_LICENSE, CONNECTOR_SOURCE.shadow, 0)),
    );
    await writeFile(
      join(build, "connectors", `${stem}.json`),
      JSON.stringify(record(id, PART_LICENSE, CONNECTOR_SOURCE.inferred, 0)),
    );
    listing.push({
      part: id,
      path: `parts/${stem}.dat`,
      license: PART_LICENSE,
      connectivity: `connectivity/${stem}.json`,
      connectors: `connectors/${stem}.json`,
    });
  }
  await writeFile(
    join(build, "parts-0-of-1.jsonl"),
    listing.map((line) => JSON.stringify(line)).join("\n"),
  );
  return build;
}

it("leaves one whole set of records when two assemblies into the same directory run at once", async () => {
  const build = await recordsBuild(RACING_PARTS);
  const parent = await mkdtemp(join(tmpdir(), "brr-library-race-"));
  directories.push(parent);
  const out = join(parent, "library-connectors");
  const assemble = () =>
    assembleLibraryConnectors({
      build,
      out,
      ldraw,
      shadow,
      sectionVocabulary: VOCABULARY,
      packs: {},
    });

  const firstRun = assemble();
  const settled = { first: false };
  void firstRun.finally(() => (settled.first = true)).catch(() => undefined);
  while (!settled.first && (await filesUnder(parent).catch(() => [])).length < RACING_PARTS / 4) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const [first, second] = await Promise.all([firstRun, assemble()]);

  const index = JSON.parse(await readFile(join(out, LIBRARY_CONNECTORS_INDEX_FILE), "utf8"));
  const packageFiles = await Promise.all(
    (["connectivity", "connectors"] as const).map(async (pkg) => {
      const packageIndex = JSON.parse(await readFile(join(out, index[pkg].file), "utf8"));
      return Object.values<{ file: string }>(packageIndex.parts).map(({ file }) => file);
    }),
  );
  expect({
    second,
    records: first.records,
    files: (await filesUnder(out)).toSorted(),
    beside: await readdir(parent),
  }).toEqual({
    second: first,
    records: { connectivity: RACING_PARTS, connectors: RACING_PARTS },
    files: [
      LIBRARY_CONNECTORS_INDEX_FILE,
      contentAddressedName(LIBRARY_CONNECTORS_INDEX_FILE, first.index.sha256),
      index.connectivity.file,
      index.connectors.file,
      ...packageFiles.flat(),
    ].toSorted(),
    beside: ["library-connectors"],
  });
});

it("publishes each part's records under their content addresses, whatever licence the part names, and stamps the connector records with the section vocabulary", async () => {
  const { out, pin } = await assembled();

  expect(pin).toMatchObject({
    parts: 2,
    records: { connectivity: 1, connectors: 2 },
    partsWithPieces: 1,
  });
  const indexText = await readFile(join(out, LIBRARY_CONNECTORS_INDEX_FILE), "utf8");
  expect(
    await readFile(
      join(out, contentAddressedName(LIBRARY_CONNECTORS_INDEX_FILE, pin.index.sha256)),
      "utf8",
    ),
  ).toBe(indexText);
  const index = JSON.parse(indexText);
  expect(index).toMatchObject({ format: 1, ldraw, shadow, sectionVocabulary: VOCABULARY });
  for (const [pkg, stamped] of [
    ["connectivity", undefined],
    ["connectors", VOCABULARY],
  ] as const) {
    const packageIndex = JSON.parse(await readFile(join(out, index[pkg].file), "utf8"));
    expect(packageIndex.sectionVocabulary).toBe(stamped);
    const file: string = packageIndex.parts["ldraw:3815c01"].file;
    expect(file).toMatch(new RegExp(`^${pkg}/3815c01\\.[0-9a-f]{16}\\.json$`, "u"));
    expect(JSON.parse(await readFile(join(out, file), "utf8")).sectionVocabulary).toBe(stamped);
  }
});

it("packs both records of each listed part a world places outside the bundle, as the files hold them", async () => {
  const { out } = await assembled();
  const read = async (file: string) => JSON.parse(await readFile(join(out, file), "utf8"));

  const index = await read(LIBRARY_CONNECTORS_INDEX_FILE);

  const recordOf = async (pkg: "connectivity" | "connectors") =>
    read((await read(index[pkg].file)).parts["ldraw:3815c01"].file);
  expect(index.packs).toEqual([{ file: expect.any(String), parts: ["ldraw:3815c01"] }]);
  expect(await read(index.packs[0].file)).toEqual({
    parts: {
      "ldraw:3815c01": {
        connectivity: await recordOf("connectivity"),
        connectors: await recordOf("connectors"),
      },
    },
  });
});

it("assembles a byte-identical index whatever locale the pipeline runs in", async () => {
  const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const build = await mkdtemp(join(tmpdir(), "brr-library-build-"));
  directories.push(build);
  const listing = ["ldraw:3hx", "ldraw:3chx", "ldraw:3cz"].map((part) => ({
    part,
    path: `parts/${part.slice("ldraw:".length)}.dat`,
    license: PART_LICENSE,
    connectivity: null,
    connectors: null,
  }));
  await writeFile(
    join(build, "parts-0-of-1.jsonl"),
    listing.map((line) => JSON.stringify(line)).join("\n"),
  );
  const assembleScript = [
    `const { assembleLibraryConnectors } = await import("./src/library-connectors/assemble.ts");`,
    `const pin = await assembleLibraryConnectors(JSON.parse(process.env.BRR_ASSEMBLE));`,
    `process.stdout.write(pin.index.sha256);`,
  ].join("\n");
  const indexHashIn = async (locale: string): Promise<string> => {
    const out = await mkdtemp(join(tmpdir(), "brr-library-out-"));
    directories.push(out);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "--eval", assembleScript],
      {
        cwd: toolRoot,
        env: {
          ...process.env,
          LANG: locale,
          LC_ALL: locale,
          BRR_ASSEMBLE: JSON.stringify({
            build,
            out,
            ldraw,
            shadow,
            sectionVocabulary: VOCABULARY,
            packs: {},
          }),
        },
      },
    );
    return stdout;
  };

  const english = await indexHashIn("C.UTF-8");
  const czech = await indexHashIn("cs_CZ.UTF-8");

  expect(english).toMatch(/^[0-9a-f]{64}$/u);
  expect(czech).toBe(english);
});

class RecordingStore implements ObjectStore {
  readonly types = new Map<string, string | undefined>();

  async has(): Promise<boolean> {
    return false;
  }

  async put(
    key: string,
    _body: Uint8Array,
    headers: Readonly<Record<string, string>>,
  ): Promise<void> {
    this.types.set(key, headers["Content-Type"]);
  }
}

class MemoryStore implements PrunableStore {
  readonly objects = new Map<string, Uint8Array>();

  async has(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    this.objects.set(key, body);
  }

  readonly read = async (key: string): Promise<Uint8Array | undefined> => this.objects.get(key);

  async get(key: string): Promise<Uint8Array | undefined> {
    return this.objects.get(key);
  }

  async list(prefix: string): Promise<ReadonlyArray<StoredObject>> {
    return [...this.objects]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, body]) => ({ key, size: body.length }));
  }

  async delete(keys: ReadonlyArray<string>): Promise<void> {
    for (const key of keys) this.objects.delete(key);
  }
}

async function filesUnder(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

it("publishes every file the assembly wrote as JSON under library-connectors/, with the pinned index under its pinned hash", async () => {
  const { out, pin } = await assembled();
  const store = new RecordingStore();

  await uploadPublication(libraryConnectorsPublication, store, out, pin, "gzip");

  const indexKey = `library-connectors/library-connectors.${pin.index.sha256.slice(0, 16)}.json`;
  expect(publicationIndexKey(libraryConnectorsPublication, pin)).toBe(indexKey);
  const addressed = (await filesUnder(out)).filter(
    (file) => file !== LIBRARY_CONNECTORS_INDEX_FILE,
  );
  expect([...store.types.keys()].toSorted()).toEqual(
    [...new Set([...addressed.map((file) => `library-connectors/${file}`), indexKey])].toSorted(),
  );
  expect(new Set(store.types.values())).toEqual(new Set(["application/json"]));
});

it("routes the CLI's served command to the committed pin's index under library-connectors/", async () => {
  const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const committed = JSON.parse(
    await readFile(join(toolRoot, "..", "..", LIBRARY_CONNECTORS_PIN), "utf8"),
  ) as LibraryConnectorsPin;
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(`${request.method} ${request.url}`);
    response.end(
      JSON.stringify({
        connectivity: { file: "connectivity.0000000000000001.json" },
        connectors: { file: "connectors.0000000000000002.json" },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["src/library-connectors/cli.ts", "served"],
      {
        cwd: toolRoot,
        env: {
          ...process.env,
          PART_BUNDLE_BASE_URL: `http://127.0.0.1:${port}/`,
          GITHUB_OUTPUT: "",
        },
      },
    );
    const indexPath = `/library-connectors/library-connectors.${committed.index.sha256.slice(0, 16)}.json`;
    expect(requested).toEqual([`GET ${indexPath}`]);
    expect(stdout).toBe(`http://127.0.0.1:${port}${indexPath}: served\n`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

it("the library-connectors pointer's manifest references the pinned index, both package indexes and every record they list", async () => {
  const { out, pin } = await assembled();
  const store = new MemoryStore();
  await uploadPublication(libraryConnectorsPublication, store, out, pin, "gzip");

  const { indexes, files } = await libraryConnectorsPointer.references(pin.index, store.read);

  expect(indexes).toHaveLength(3);
  expect([...indexes, ...files.map((file) => file.key)].toSorted()).toEqual(
    [...store.objects.keys()].toSorted(),
  );
});

it("the library-connectors pointer verifies the previous index an earlier release wrote, and prune keeps every file it names, in top and part fields this release doesn't know too", async () => {
  const store = new MemoryStore();
  const stored = async (name: string, text: string): Promise<string> => {
    const addressed = contentAddressedName(name, sha256Hex(text));
    await store.put(`library-connectors/${addressed}`, new TextEncoder().encode(text));
    return addressed;
  };
  const storedJson = (key: string): unknown => {
    const bytes = store.objects.get(key);
    if (bytes === undefined) throw new Error(`${key} is not stored`);
    return JSON.parse(new TextDecoder().decode(bytes));
  };
  const earlier = await assembled(2);
  const current = await assembled(3);
  for (const { out, pin } of [earlier, current]) {
    await uploadPublication(libraryConnectorsPublication, store, out, pin, "gzip");
  }
  const top = v.parse(
    v.looseObject({ connectors: v.looseObject({ file: v.string() }) }),
    storedJson(publicationIndexKey(libraryConnectorsPublication, earlier.pin)),
  );
  const packageFile = top.connectors.file;
  const packageDigest = contentDigestOf(packageFile);
  if (packageDigest === null) throw new Error(`${packageFile} is not content-addressed`);
  const packageIndex = v.parse(
    v.looseObject({ parts: v.record(v.string(), v.nullable(v.looseObject({ file: v.string() }))) }),
    storedJson(`library-connectors/${packageFile}`),
  );
  const part = packageIndex.parts["ldraw:3815c01"];
  if (part === undefined || part === null) throw new Error("the part's records");
  const retiredTopFile = await stored("retired/package.json", "named only by a top-level field");
  const retiredPartFile = await stored("retired/3815c01.json", "named only by a part field");
  const olderPackage = await stored(
    packageFile.replace(`.${packageDigest}`, ""),
    JSON.stringify({
      ...packageIndex,
      parts: { ...packageIndex.parts, "ldraw:3815c01": { ...part, retiredFile: retiredPartFile } },
    }),
  );
  const olderText = JSON.stringify({
    ...top,
    connectors: { ...top.connectors, file: olderPackage },
    retiredPackage: { file: retiredTopFile },
  });
  const olderIndex = await stored(LIBRARY_CONNECTORS_INDEX_FILE, olderText);
  await store.put(
    libraryConnectorsPointer.key,
    libraryConnectorsPointer.encode({
      current: current.pin.index,
      previous: { file: LIBRARY_CONNECTORS_INDEX_FILE, sha256: sha256Hex(olderText) },
    }),
  );
  const named = [olderIndex, olderPackage, retiredTopFile, retiredPartFile].map(
    (file) => `library-connectors/${file}`,
  );

  expect(await verifyServedPointer(libraryConnectorsPointer, store.read, "all")).toEqual([]);
  await pruneUnreferenced(libraryConnectorsPointer, store, false);
  expect(named.filter((key) => !store.objects.has(key))).toEqual([]);
  expect(await verifyServedPointer(libraryConnectorsPointer, store.read, "all")).toEqual([]);
});

it("prune keeps the current and previous indexes and every record they share, deletes the rest, and refuses while a kept package index is missing", async () => {
  const store = new MemoryStore();
  const pins: LibraryConnectorsPin[] = [];
  for (const piece of [2, 3, 4]) {
    const { out, pin } = await assembled(piece);
    await uploadPublication(libraryConnectorsPublication, store, out, pin, "gzip");
    pins.push(pin);
  }
  const [first, second, third] = pins;
  if (!first || !second || !third) throw new Error("three pins");
  for (const pin of pins) await movePointer(libraryConnectorsPointer, store, pin.index);
  const keys = async (pin: LibraryConnectorsPin) => {
    const { indexes, files } = await libraryConnectorsPointer.references(pin.index, store.read);
    return [...indexes, ...files.map((file) => file.key)];
  };
  const kept = new Set([...(await keys(second)), ...(await keys(third))]);
  const firstOnly = (await keys(first)).filter((key) => !kept.has(key));
  const shared = (await keys(first)).filter((key) => kept.has(key));
  expect(shared.length).toBeGreaterThan(0);

  const outcome = await pruneUnreferenced(libraryConnectorsPointer, store, false);

  expect(outcome.doomed.map((object) => object.key).toSorted()).toEqual(firstOnly.toSorted());
  expect(shared.every((key) => store.objects.has(key))).toBe(true);
  expect((await pruneUnreferenced(libraryConnectorsPointer, store, false)).deleted).toBe(0);

  const [, secondPackage] = (await libraryConnectorsPointer.references(second.index, store.read))
    .indexes;
  if (secondPackage === undefined) throw new Error("a package index");
  store.objects.delete(secondPackage);
  const before = [...store.objects.keys()].toSorted();
  await expect(pruneUnreferenced(libraryConnectorsPointer, store, false)).rejects.toThrow(
    "is not stored",
  );
  expect([...store.objects.keys()].toSorted()).toEqual(before);
});

it("the library-connectors prune keeps the index the bundle the replaced app pins names beyond its own current and previous, and refuses while a named index is missing", async () => {
  const store = new MemoryStore();
  const pins: LibraryConnectorsPin[] = [];
  for (const piece of [2, 3, 4, 5]) {
    const { out, pin } = await assembled(piece);
    await uploadPublication(libraryConnectorsPublication, store, out, pin, "gzip");
    pins.push(pin);
  }
  const [replacedPin, firstPin, secondPin, thirdPin] = pins;
  if (!replacedPin || !firstPin || !secondPin || !thirdPin) throw new Error("four pins");
  const manifests = {
    replaced: "manifest.0000000000000001.json",
    current: "manifest.0000000000000002.json",
  };
  const nameIndex = async (manifest: string, index: LibraryConnectorsPin["index"]) => {
    for (const lod of ["standard", "low", "far"]) {
      await store.put(
        `${lod}/${manifest}`,
        new TextEncoder().encode(JSON.stringify({ compiler: { libraryConnectors: index } })),
      );
    }
  };
  await nameIndex(manifests.replaced, replacedPin.index);
  await nameIndex(manifests.current, thirdPin.index);
  const bundle = partBundlePointer(async () => []);
  await store.put(
    bundle.key,
    bundle.encode({ current: manifests.current, previous: manifests.replaced }),
  );
  const adapter = {
    ...libraryConnectorsPointer,
    retained: () => liveBundleLibraryConnectorsIndexes(store.read),
  };
  for (const pin of [firstPin, secondPin, thirdPin]) await movePointer(adapter, store, pin.index);
  const keys = async (pin: LibraryConnectorsPin) => {
    const { indexes, files } = await adapter.references(pin.index, store.read);
    return [...indexes, ...files.map((file) => file.key)];
  };
  const kept = new Set([
    ...(await keys(replacedPin)),
    ...(await keys(secondPin)),
    ...(await keys(thirdPin)),
  ]);
  const firstOnly = (await keys(firstPin)).filter((key) => !kept.has(key));
  expect(firstOnly.length).toBeGreaterThan(0);

  const outcome = await pruneUnreferenced(adapter, store, false);

  expect(outcome.doomed.map((object) => object.key).toSorted()).toEqual(firstOnly.toSorted());
  expect((await keys(replacedPin)).every((key) => store.objects.has(key))).toBe(true);
  expect((await pruneUnreferenced(adapter, store, false)).deleted).toBe(0);

  await nameIndex(manifests.replaced, firstPin.index);
  const before = [...store.objects.keys()].toSorted();
  await expect(pruneUnreferenced(adapter, store, false)).rejects.toThrow("is not stored");
  expect([...store.objects.keys()].toSorted()).toEqual(before);
});
