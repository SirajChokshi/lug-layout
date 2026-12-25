import {
  CONNECTIVITY_LICENSE,
  CONNECTOR_SOURCE,
  LIBRARY_CONNECTORS_INDEX_FILE,
  contentDigestOf,
  type LibraryConnectorsPin,
} from "@brr/schema/bundle";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as v from "valibot";
import { afterEach, expect, it } from "vitest";
import { contentAddressedName } from "../publish.ts";
import { assembleLibraryConnectors } from "./assemble.ts";
import { libraryConnectorsPointer, libraryConnectorsPublication } from "./publish.ts";
import {
  publicationIndexKey,
  pruneUnreferenced,
  uploadPublication,
  verifyServedPointer,
} from "../publication/pinned-publication.ts";
import { filesUnder, MemoryStore, RecordingStore } from "../r2.test-support.ts";
import { sha256Hex } from "../r2.ts";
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
    assembleLibraryConnectors({ build, out, ldraw, shadow, sectionVocabulary: VOCABULARY });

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

it("publishes every file the assembly wrote as JSON under library-connectors/, with the pinned index under its pinned hash", async () => {
  const { out, pin } = await assembled();
  const store = new RecordingStore();

  await uploadPublication(libraryConnectorsPublication, store, out, pin);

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

it("the library-connectors pointer's manifest references the pinned index, both package indexes and every record they list", async () => {
  const { out, pin } = await assembled();
  const store = new MemoryStore();
  await uploadPublication(libraryConnectorsPublication, store, out, pin);

  const { indexes, files } = await libraryConnectorsPointer.references(pin.index, (key) =>
    store.get(key),
  );

  expect(indexes).toHaveLength(3);
  expect([...indexes, ...files.map((file) => file.key)].toSorted()).toEqual(
    [...store.objects.keys()].toSorted(),
  );
});

it("the library-connectors pointer verifies the previous index an earlier release wrote, and prune keeps every file it names, in top and part fields this release doesn't know too", async () => {
  const store = new MemoryStore();
  const read = (key: string) => store.get(key);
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
    await uploadPublication(libraryConnectorsPublication, store, out, pin);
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

  expect(await verifyServedPointer(libraryConnectorsPointer, read, "all")).toEqual([]);
  await pruneUnreferenced(libraryConnectorsPointer, store, false);
  expect(named.filter((key) => !store.objects.has(key))).toEqual([]);
  expect(await verifyServedPointer(libraryConnectorsPointer, read, "all")).toEqual([]);
});
