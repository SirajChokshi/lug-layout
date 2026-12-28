import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { OmrErratum, OmrLibraryPin, Palette, PaletteModel } from "@brr/schema/bundle";
import {
  bundleRoots,
  droppedPins,
  lockDrift,
  restoreFiles,
  verifyConnectivity,
  verifyOmrErrata,
} from "./fetch-ldraw.ts";
import { DOWNLOAD_RETRY, type RetryingFetch } from "./fetch-retry.ts";
import { tarGz } from "./catalog/tar-gz.test-support.ts";
import { auditClosure, bundleClosure, type LdrawFiles } from "./ldraw-closure.ts";

const SOURCE = {
  kind: "github-mirror",
  repo: "shadow/library",
  commit: "pinned",
  root: "",
} as const;
const INCLUDER = "parts/includer.dat";
const INCLUDER_TEXT = "0 !LDCAD SNAP_INCL [ref=Target.dat]\n";

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

const directory = mkdtempSync(join(tmpdir(), "connectivity-"));
mkdirSync(join(directory, "parts"), { recursive: true });
writeFileSync(join(directory, INCLUDER), INCLUDER_TEXT);
const pinned = {
  source: SOURCE,
  files: { [INCLUDER]: sha256(INCLUDER_TEXT) },
};

const STATION_FILE = "station.mpd";
const STATION_TEXT =
  "0 FILE station.ldr\r\n1 7 460 0 140 -1 0 0 0 1 0 0 0 -1 3020.DAT\r\n1 7 470 0 -140 -1 0 0 0 1 0 0 0 -1 3020.DAT\r\n";
const STATION_SHA256 = createHash("sha256").update(STATION_TEXT).digest("hex");
writeFileSync(join(directory, STATION_FILE), STATION_TEXT);
const roots = { omr: directory, generated: directory };

function station(hash: string): PaletteModel {
  return {
    name: "station",
    origin: "omr",
    file: STATION_FILE,
    sha256: hash,
    source: "omr",
    retrieved: "now",
  };
}

const plate: OmrErratum = {
  model: "station",
  file: STATION_FILE,
  sha256: STATION_SHA256,
  line: 2,
  from: "1 7 460 0 140 -1 0 0 0 1 0 0 0 -1 3020.DAT",
  to: "1 7 470 0 140 -1 0 0 0 1 0 0 0 -1 3020.DAT",
  evidence: {
    kind: "mirror-twin",
    twin: { line: 3, text: "1 7 470 0 -140 -1 0 0 0 1 0 0 0 -1 3020.DAT" },
    summary: "mirrored pair",
  },
};

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("verifyConnectivity", () => {
  it("fails when a pinned shadow file includes a target the pinned closure leaves out", async () => {
    expect(await verifyConnectivity(pinned, SOURCE, directory, { [INCLUDER]: "" })).toEqual([
      `${INCLUDER} includes target.dat, which the pinned closure leaves out; run fetch-ldraw`,
    ]);
  });

  it("passes once the target is in the pinned closure", async () => {
    expect(
      await verifyConnectivity(pinned, SOURCE, directory, {
        [INCLUDER]: "",
        "parts/target.dat": "",
      }),
    ).toEqual([]);
  });
});

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const PRESENT = "parts/3001.dat";
const PRESENT_TEXT = "0 Brick 2 x 4\n";
const MISSING = "parts/3003.dat";
const MISSING_TEXT = "0 Brick 2 x 2\n";
const UNPINNED = "parts/3002.dat";
const LOCK = { [PRESENT]: sha256(PRESENT_TEXT), [MISSING]: sha256(MISSING_TEXT) };
const NOT_FOUND = 404;
const ARCHIVE = "ldraw-parts.tar.gz";
const ARCHIVE_BYTES = 16 * 1024 * 1024;

function rawUrl(path: string): string {
  return `https://raw.githubusercontent.com/${SOURCE.repo}/${SOURCE.commit}/${path}`;
}

function serving(answers: Readonly<Record<string, ReadonlyArray<number | string>>>) {
  const requested: string[] = [];
  const sleeps: number[] = [];
  const network: RetryingFetch = {
    fetch: async (url) => {
      const script = answers[url] ?? [];
      const served = requested.filter((seen) => seen === url).length;
      const answer = script[Math.min(served, script.length - 1)];
      requested.push(url);
      if (typeof answer === "string") return new Response(answer);
      return new Response(null, { status: answer ?? NOT_FOUND });
    },
    clock: {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
      now: () => 0,
    },
    policy: DOWNLOAD_RETRY,
    log: () => {},
  };
  return { network, requested, sleeps };
}

function exitedPid(): number {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  if (pid === undefined) throw new Error("could not start node");
  return pid;
}

function memoryFiles(entries: Readonly<Record<string, string>>): LdrawFiles {
  return {
    read: async (paths) =>
      new Map(
        paths.flatMap((path) => {
          const text = entries[path];
          return text === undefined ? [] : [[path, new TextEncoder().encode(text)] as const];
        }),
      ),
  };
}

describe("lockDrift", () => {
  it("names each pin a fresh fetch from the current inputs would add, drop or change in every closure, keeping every pin a user's own file or a spec's pick reaches, through the library parts inside its embedded part and never the part itself", async () => {
    const library = {
      "LDConfig.ldr": "0 colours\n",
      "parts/3001.dat":
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 S\\3001s01.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat\n",
      "parts/s/3001s01.dat": "0 a subpart\n",
      "p/stud.dat": "0 a stud\n",
      "p/8/stud.dat": "0 a low-resolution stud\n",
      "parts/3005.dat": "0 a brick the shadow file includes\n",
      "parts/3010.dat": "0 a brick inside the user's own part\n",
      "parts/1751.dat": "0 a part nothing reaches any more\n",
      "parts/2431.dat": "0 a tile only an end-to-end spec picks\n",
      "parts/4515.dat": "0 an audited slope\n",
    };
    const shadow = {
      "LICENSE.md": "licence\n",
      "parts/3001.dat": "0 !LDCAD SNAP_INCL [ref=3005.dat]\n",
    };
    const booth = [
      "0 FILE my-booth.mpd",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 my-chimney.dat",
      "0 NOFILE",
      "0 FILE my-chimney.dat",
      "0 !LDRAW_ORG Unofficial_Part",
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3010.dat",
      "0 NOFILE",
    ].join("\n");
    const pinnedHashes = (paths: ReadonlyArray<keyof typeof library>) =>
      Object.fromEntries(paths.map((path) => [path, sha256(library[path])]));
    const lock = {
      source: SOURCE,
      files: {
        ...pinnedHashes([
          "LDConfig.ldr",
          "parts/3001.dat",
          "p/stud.dat",
          "parts/3005.dat",
          "parts/1751.dat",
          "parts/2431.dat",
        ]),
        "p/8/stud.dat": sha256("0 the stud before an upstream edit\n"),
      },
      connectivity: {
        source: SOURCE,
        files: {
          "LICENSE.md": sha256(shadow["LICENSE.md"]),
          "parts/3001.dat": sha256(shadow["parts/3001.dat"]),
        },
      },
      audit: {
        files: {},
        absentParts: [],
        connectivity: { source: SOURCE, files: { "LICENSE.md": sha256(shadow["LICENSE.md"]) } },
      },
      catalog: {},
    };
    const sources = { source: SOURCE, connectivitySource: SOURCE, catalogSources: [] };
    const palette: Palette = {
      ...sources,
      config: ["LDConfig.ldr"],
      unofficialAllowlist: [],
      parts: [],
      omrSource: SOURCE,
      models: [],
      audit: [],
    };

    const drift = lockDrift(
      lock,
      sources,
      await bundleClosure(
        bundleRoots(
          palette,
          [],
          [],
          [],
          [{ path: "user-files/my-booth.mpd", source: booth }],
          ["2431.dat"],
        ),
        memoryFiles(library),
        memoryFiles(shadow),
        memoryFiles({}),
      ),
      await auditClosure(["4515.dat", "9999.dat"], [], memoryFiles(library), memoryFiles(shadow)),
    );

    expect(drift).toEqual([
      "ldraw.lock.json files: a fresh fetch would change p/8/stud.dat",
      "ldraw.lock.json files: a fresh fetch would add parts/3010.dat",
      "ldraw.lock.json files: a fresh fetch would add parts/s/3001s01.dat",
      "ldraw.lock.json files: no input reaches parts/1751.dat, so a fresh fetch would drop it",
      "ldraw.lock.json audit: a fresh fetch would add parts/4515.dat",
      "ldraw.lock.json audit absentParts: a fresh fetch would add 9999",
    ]);
  });
});

describe("bundleClosure", () => {
  it("pins the part a project patch includes, with the subfiles and the shadow file that part needs", async () => {
    const wing = "0 a wing\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/wing-new.dat\n";
    const closure = await bundleClosure(
      { config: [], references: ["wing.dat"] },
      memoryFiles({
        "parts/wing.dat": wing,
        "parts/s/wing-new.dat": "0 its body, renamed\n",
        "parts/s/wing-old.dat": "0 its body\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 box5.dat\n",
        "p/box5.dat": "0 a box\n",
        "parts/s/unrelated.dat": "0 another body\n",
      }),
      memoryFiles({
        "parts/s/wing-old.dat": "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=R 6 4]\n",
      }),
      memoryFiles({ "parts/s/wing-new.dat": "0 !LDCAD SNAP_INCL [ref=s/wing-old.dat]\n" }),
    );
    expect([...closure.files.keys()].toSorted()).toEqual([
      "p/box5.dat",
      "parts/s/wing-new.dat",
      "parts/s/wing-old.dat",
      "parts/wing.dat",
    ]);
    expect([...closure.connectivity.keys()]).toEqual(["parts/s/wing-old.dat"]);
  });
});

describe("droppedPins", () => {
  it("names each pin a re-pin drops because no input reaches it, in every pinned section of the lock, and never one it keeps or changes", () => {
    const pins = (paths: ReadonlyArray<string>) =>
      Object.fromEntries(paths.map((path) => [path, sha256(path)]));
    const previous = {
      source: SOURCE,
      files: pins(["parts/3001.dat", "parts/1751.dat", "p/8/stud.dat"]),
      connectivity: { source: SOURCE, files: pins(["parts/3001.dat", "parts/1751.dat"]) },
      audit: {
        files: pins(["parts/4515.dat", "parts/2445.dat"]),
        absentParts: [],
        connectivity: { source: SOURCE, files: pins(["LICENSE.md", "parts/2445.dat"]) },
      },
      catalog: {},
    };
    const repinned = {
      ...previous,
      files: {
        ...pins(["parts/3001.dat", "parts/3010.dat"]),
        "p/8/stud.dat": sha256("0 the stud after an upstream edit\n"),
      },
      connectivity: { source: SOURCE, files: pins(["parts/3001.dat"]) },
      audit: {
        files: pins(["parts/4515.dat"]),
        absentParts: [],
        connectivity: { source: SOURCE, files: pins(["LICENSE.md"]) },
      },
    };

    expect(droppedPins(previous, repinned)).toEqual([
      "ldraw.lock.json files: no input reaches parts/1751.dat, so fetch-ldraw dropped it",
      "ldraw.lock.json connectivity: no input reaches parts/1751.dat, so fetch-ldraw dropped it",
      "ldraw.lock.json audit: no input reaches parts/2445.dat, so fetch-ldraw dropped it",
      "ldraw.lock.json audit connectivity: no input reaches parts/2445.dat, so fetch-ldraw dropped it",
    ]);
  });
});

describe("restoreFiles", () => {
  const restored: string[] = [];

  function cacheDirectory(): string {
    const cache = mkdtempSync(join(tmpdir(), "restore-"));
    restored.push(cache);
    mkdirSync(join(cache, "parts"), { recursive: true });
    writeFileSync(join(cache, PRESENT), PRESENT_TEXT);
    writeFileSync(join(cache, UNPINNED), "0 Brick 2 x 3\n");
    return cache;
  }

  afterEach(() => {
    for (const cache of restored.splice(0)) rmSync(cache, { recursive: true, force: true });
  });

  it("downloads a pinned file through a 503 and checks its hash, keeps a pinned file already present, and prunes an unpinned one", async () => {
    const cache = cacheDirectory();
    const upstream = serving({ [rawUrl(MISSING)]: [503, MISSING_TEXT] });

    const result = await restoreFiles(SOURCE, LOCK, cache, upstream.network);

    expect({
      result,
      requested: upstream.requested,
      sleeps: upstream.sleeps,
      restored: readFileSync(join(cache, MISSING), "utf8"),
      unpinnedKept: existsSync(join(cache, UNPINNED)),
    }).toEqual({
      result: { present: 1, downloaded: 1, pruned: 1 },
      requested: [rawUrl(MISSING), rawUrl(MISSING)],
      sleeps: [1000],
      restored: MISSING_TEXT,
      unpinnedKept: false,
    });
  });

  it.each([
    { content: MISSING_TEXT, accepted: true },
    { content: "0 Brick 1 x 2\n", accepted: false },
  ])(
    "restores from the pinned GitHub archive after raw downloads exhaust their retries only when the file matches its hash (accepted: $accepted)",
    async ({ content, accepted }) => {
      const cache = cacheDirectory();
      const requested: string[] = [];
      const archiveUrl = `https://codeload.github.com/${SOURCE.repo}/tar.gz/${SOURCE.commit}`;
      const network: RetryingFetch = {
        ...serving({}).network,
        fetch: async (url) => {
          requested.push(url);
          if (url === archiveUrl)
            return new Response(new Uint8Array(tarGz({ [`library-pinned/${MISSING}`]: content })));
          return new Response(null, { status: 503 });
        },
      };

      const outcome = await restoreFiles(SOURCE, LOCK, cache, network).catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      );
      expect({
        outcome,
        restored: existsSync(join(cache, MISSING))
          ? readFileSync(join(cache, MISSING), "utf8")
          : null,
      }).toEqual(
        accepted
          ? { outcome: { present: 1, downloaded: 1, pruned: 1 }, restored: MISSING_TEXT }
          : { outcome: `hash mismatch ${MISSING} from ${SOURCE.repo}`, restored: null },
      );
      expect(requested).toEqual([
        ...Array.from({ length: DOWNLOAD_RETRY.attempts }, () => rawUrl(MISSING)),
        archiveUrl,
      ]);
    },
  );

  it.each([
    {
      name: "CRLF archive and LF pin",
      archived: "0 Brick 2 x 2\r\n",
      pin: MISSING_TEXT,
      accepted: true,
    },
    {
      name: "LF archive and CRLF pin",
      archived: MISSING_TEXT,
      pin: "0 Brick 2 x 2\r\n",
      accepted: true,
    },
    {
      name: "changed content and CRLF archive",
      archived: "0 Brick 1 x 2\r\n",
      pin: MISSING_TEXT,
      accepted: false,
    },
  ])(
    "restores only the exact pinned bytes from an archive ($name)",
    async ({ archived, pin, accepted }) => {
      const cache = cacheDirectory();
      const archiveUrl = `https://codeload.github.com/${SOURCE.repo}/tar.gz/${SOURCE.commit}`;
      const network: RetryingFetch = {
        ...serving({}).network,
        fetch: async (url) =>
          url === archiveUrl
            ? new Response(new Uint8Array(tarGz({ [`library-pinned/${MISSING}`]: archived })))
            : new Response(null, { status: 503 }),
      };
      const lock = { ...LOCK, [MISSING]: sha256(pin) };
      const outcome = await restoreFiles(SOURCE, lock, cache, network).catch((error: unknown) =>
        error instanceof Error ? error.message : String(error),
      );
      expect({
        outcome,
        restored: existsSync(join(cache, MISSING))
          ? readFileSync(join(cache, MISSING), "utf8")
          : null,
      }).toEqual(
        accepted
          ? { outcome: { present: 1, downloaded: 1, pruned: 1 }, restored: pin }
          : { outcome: `hash mismatch ${MISSING} from ${SOURCE.repo}`, restored: null },
      );
    },
  );

  it("rejects a raw download that differs from its pin only in line endings", async () => {
    const cache = cacheDirectory();
    const upstream = serving({ [rawUrl(MISSING)]: ["0 Brick 2 x 2\r\n"] });
    await expect(restoreFiles(SOURCE, LOCK, cache, upstream.network)).rejects.toThrow(
      `hash mismatch ${MISSING} from ${SOURCE.repo}`,
    );
    expect(existsSync(join(cache, MISSING))).toBe(false);
  });

  it("prunes the staged download an exited restore left, and keeps a running restore's", async () => {
    const cache = cacheDirectory();
    const exited = `3003.dat.writing-${exitedPid()}-${OWNER_ID}`;
    const running = `3003.dat.writing-${process.pid}-${OWNER_ID}`;
    for (const name of [exited, running]) writeFileSync(join(cache, "parts", name), "partial");

    const result = await restoreFiles(
      SOURCE,
      LOCK,
      cache,
      serving({ [rawUrl(MISSING)]: [MISSING_TEXT] }).network,
    );

    expect({ result, parts: readdirSync(join(cache, "parts")).toSorted() }).toEqual({
      result: { present: 1, downloaded: 1, pruned: 2 },
      parts: [running, "3001.dat", "3003.dat"].toSorted(),
    });
  });

  it.each([
    {
      upstream: "answers 404",
      answers: [404, MISSING_TEXT],
      error: `pinned file ${MISSING} is missing from ${SOURCE.repo}@${SOURCE.commit}`,
    },
    {
      upstream: "serves bytes that don't match the pin",
      answers: ["0 Brick 1 x 2\n", MISSING_TEXT],
      error: `hash mismatch ${MISSING} from ${SOURCE.repo}`,
    },
  ])(
    "fails at once, without retrying or writing the file, when upstream $upstream",
    async ({ answers, error }) => {
      const cache = cacheDirectory();
      const upstream = serving({ [rawUrl(MISSING)]: answers });

      await expect(restoreFiles(SOURCE, LOCK, cache, upstream.network)).rejects.toThrow(error);
      expect({
        requested: upstream.requested,
        sleeps: upstream.sleeps,
        written: existsSync(join(cache, MISSING)),
      }).toEqual({ requested: [rawUrl(MISSING)], sleeps: [], written: false });
    },
  );

  it("never shows a reader part of a pinned archive while a second restore of it, begun into an empty directory before the first finished, writes it again", async () => {
    const cache = mkdtempSync(join(tmpdir(), "restore-race-"));
    restored.push(cache);
    const archive = new Uint8Array(ARCHIVE_BYTES).map((_, index) => index % 251);
    const lock = { [ARCHIVE]: sha256(archive) };
    const { promise: secondMayDownload, resolve: downloadSecond } = Promise.withResolvers<void>();
    const first = serving({}).network;
    const second: RetryingFetch = {
      ...first,
      fetch: async () => {
        await secondMayDownload;
        return new Response(archive);
      },
    };
    const target = join(cache, ARCHIVE);

    const secondRestore = restoreFiles(SOURCE, lock, cache, second);
    await restoreFiles(SOURCE, lock, cache, { ...first, fetch: async () => new Response(archive) });
    const sizes: number[] = [];
    const restoring = { again: true };
    const reader = (async () => {
      while (restoring.again) sizes.push(await stat(target).then(({ size }) => size));
    })();
    downloadSecond();
    await secondRestore;
    restoring.again = false;
    await reader;

    expect({
      partial: sizes.filter((size) => size !== ARCHIVE_BYTES),
      restored: sha256(readFileSync(target)),
      files: readdirSync(cache),
    }).toEqual({ partial: [], restored: lock[ARCHIVE], files: [ARCHIVE] });
  });
});

describe("verifyOmrErrata", () => {
  it("passes an erratum whose pin, line and evidence all read as recorded in the restored file", async () => {
    expect(await verifyOmrErrata({ errata: [plate] }, [station(STATION_SHA256)], roots)).toEqual(
      [],
    );
    const library: OmrLibraryPin = {
      source: SOURCE,
      files: { [STATION_FILE]: { sha256: STATION_SHA256, bytes: STATION_TEXT.length } },
    };
    expect(await verifyOmrErrata({ errata: [plate] }, [], roots, library)).toEqual([]);
    expect(
      await verifyOmrErrata({ errata: [{ ...plate, sha256: "e".repeat(64) }] }, [], roots, library),
    ).toEqual([
      `erratum for station line 2 pins ${STATION_FILE} ${"e".repeat(64)}, but the OMR library pins ${STATION_FILE} ${STATION_SHA256}; re-check it against the new file`,
    ]);
  });

  it("fails an erratum once its model is re-pinned, its evidence no longer reads as recorded, or it names no OMR model", async () => {
    const repinned = "f".repeat(64);
    const staleTwin: OmrErratum = {
      ...plate,
      evidence: {
        kind: "mirror-twin",
        twin: { line: 1, text: "1 7 470 0 -140" },
        summary: "mirrored pair",
      },
    };
    expect(
      await verifyOmrErrata(
        { errata: [plate, staleTwin, { ...plate, model: "garage" }] },
        [station(repinned)],
        roots,
      ),
    ).toEqual([
      `erratum for station line 2 pins ${STATION_FILE} ${STATION_SHA256}, but the palette pins ${STATION_FILE} ${repinned}; re-check it against the new file`,
      `erratum for station line 2 pins ${STATION_FILE} ${STATION_SHA256}, but the palette pins ${STATION_FILE} ${repinned}; re-check it against the new file`,
      "erratum for garage line 2: no OMR model garage in the palette or the OMR library",
    ]);
    expect(
      await verifyOmrErrata({ errata: [staleTwin] }, [station(STATION_SHA256)], roots),
    ).toEqual([
      'erratum for station line 2: line 1 reads "0 FILE station.ldr", not "1 7 470 0 -140"',
    ]);
  });
});
