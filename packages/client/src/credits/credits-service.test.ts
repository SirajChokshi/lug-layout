import {
  ASSET_FETCHER,
  BUNDLE_LODS,
  LINK_PROGRESS_SHARE,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
} from "@brr/catalog";
import {
  BundleIndex,
  ConnectorIndexFile,
  PinnedOmrErrataFile,
  SectionVocabularyFile,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { silentPeers } from "../catalog/silent-peers.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { CREDITS } from "../tokens.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class UnreachableFetcher extends BundleDirectoryFetcher {
  constructor(private readonly reachable: (path: string) => boolean) {
    super();
  }

  override async bytes(path: string): Promise<ArrayBuffer> {
    if (!this.reachable(path)) throw new Error("Failed to fetch");
    return super.bytes(path);
  }

  override async text(path: string): Promise<string> {
    if (!this.reachable(path)) throw new Error("Failed to fetch");
    return super.text(path);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function bundleJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, bundleRoot), "utf8"));
}

it("credits the license and every attribution line of each level of detail's connectivity package and section vocabulary, on the page and in the exported text", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const credits = container.get(CREDITS);
  const view = await credits.load();
  const text = credits.exportText(view);
  for (const lod of BUNDLE_LODS) {
    const manifestPath = `${lod}/manifest.json`;
    const manifest = decodedOrThrow(
      decode(BundleIndex, await bundleJson(manifestPath)),
      manifestPath,
    );
    const indexPath = `${lod}/${manifest.connectivity.file}`;
    const connectivity = decodedOrThrow(
      decode(ConnectorIndexFile, await bundleJson(indexPath)),
      indexPath,
    );
    const shipped = [{ licenses: connectivity.licenses, attribution: connectivity.attribution }];
    if (manifest.compiler) {
      const vocabularyPath = `${lod}/${manifest.compiler.sectionVocabulary.file}`;
      const vocabulary = decodedOrThrow(
        decode(SectionVocabularyFile, await bundleJson(vocabularyPath)),
        vocabularyPath,
      );
      shipped.push({ licenses: [vocabulary.license], attribution: vocabulary.attribution });
    }
    for (const credited of shipped) {
      expect(credited.attribution).not.toEqual([]);
      expect(view.dataPackages).toContainEqual(expect.objectContaining(credited));
      for (const line of [...credited.licenses, ...credited.attribution]) {
        expect(text).toContain(line);
      }
    }
  }
});

it("credits every OMR erratum each level of detail bakes in as modified from OMR, on the page and in the exported text", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const credits = container.get(CREDITS);
  const view = await credits.load();
  const text = credits.exportText(view);
  const baked: string[] = [];
  for (const lod of BUNDLE_LODS) {
    const manifestPath = `${lod}/manifest.json`;
    const manifest = decodedOrThrow(
      decode(BundleIndex, await bundleJson(manifestPath)),
      manifestPath,
    );
    for (const model of manifest.models) {
      for (const erratum of model.errata ?? []) {
        baked.push(`${lod} ${model.name} ${erratum.line}`);
        expect(view.sets.find((set) => set.name === model.name)?.errata).toContainEqual(erratum);
        expect(text).toContain(
          `Modified from OMR, line ${erratum.line}: ${erratum.from} → ${erratum.to}. ${erratum.summary}`,
        );
      }
    }
  }
  expect(text).toContain(", 1 inline part copy replaced by the official part");
  expect(baked.length, "the bundle bakes at least one OMR erratum").toBeGreaterThan(0);
  const standard = decodedOrThrow(
    decode(BundleIndex, await bundleJson("standard/manifest.json")),
    "standard/manifest.json",
  );
  const pinned = decodedOrThrow(
    decode(PinnedOmrErrataFile, await bundleJson(`standard/${standard.omrErrata?.file ?? ""}`)),
    "omr-errata",
  );
  const bakedFiles = new Set(standard.models.map((model) => model.sha256));
  const moreSets = Object.entries(pinned.files).filter(([sha256]) => !bakedFiles.has(sha256));
  expect(moreSets.length, "More sets files carry errata").toBeGreaterThan(0);
  expect(view.pinnedOmrErrata).toEqual(pinned.files);
  expect(view.correctedOmrFiles.map((file) => file.sha256).toSorted()).toEqual(
    moreSets.map(([sha256]) => sha256).toSorted(),
  );
  for (const [sha256, errata] of moreSets) {
    expect(text).toContain(`  ${pinned.models[sha256]} (sha256 ${sha256})`);
    for (const erratum of errata)
      expect(text).toContain(
        `    Modified from OMR, line ${erratum.line}: ${erratum.from} → ${erratum.to}. ${erratum.summary}`,
      );
  }
});

it.each([
  {
    reached: "the standard level alone",
    reachable: (path: string) => !/^(?:far|low)\//u.test(path),
    missing: [
      "far LDraw files",
      "far connector data",
      "far section vocabulary",
      "low LDraw files",
      "low connector data",
      "low section vocabulary",
    ],
    listsFiles: true,
  },
  {
    reached: "the standard level's index alone",
    reachable: (path: string) => path === "manifest.json" || path.startsWith("standard/manifest."),
    missing: [
      "corrections to More sets",
      "far LDraw files",
      "far connector data",
      "far section vocabulary",
      "low LDraw files",
      "low connector data",
      "low section vocabulary",
      "standard LDraw files",
      "standard connector data",
      "standard section vocabulary",
    ],
    listsFiles: false,
  },
])(
  "writes the credits it can reach, and names the rest, with $reached reachable",
  async ({ reachable, missing, listsFiles }) => {
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
    container.rebind(ASSET_FETCHER).toConstantValue(new UnreachableFetcher(reachable));
    const credits = container.get(CREDITS);
    await expect(credits.load()).rejects.toThrow("Failed to fetch");

    const view = await credits.loadReachable();
    const text = credits.exportText(view);

    expect(view.missing).toEqual(missing);
    expect(view.licenses.length > 0).toBe(listsFiles);
    expect(view.sets.length).toBeGreaterThan(0);
    expect(text).toContain(`Incomplete: these credits couldn't be reached`);
    expect(text).toContain(missing.join(", "));
  },
);

class AskedFetcher extends BundleDirectoryFetcher {
  readonly asked: string[] = [];
  reading = 0;

  constructor(private readonly answer: (path: string) => Promise<void>) {
    super();
  }

  private async read<T>(path: string, file: () => Promise<T>): Promise<T> {
    this.asked.push(path);
    await this.answer(path);
    this.reading++;
    try {
      return await file();
    } finally {
      this.reading--;
    }
  }

  override bytes(path: string): Promise<ArrayBuffer> {
    return this.read(path, () => super.bytes(path));
  }

  override text(path: string): Promise<string> {
    return this.read(path, () => super.text(path));
  }

  async idle(): Promise<void> {
    for (let quiet = 0; quiet < 20; quiet = this.reading === 0 ? quiet + 1 : 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
}

function creditsReading(fetcher: IAssetFetcher) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  return container.get(CREDITS);
}

const LOW = /^low\//u;

function libraryParts(path: string): boolean {
  return path.startsWith("standard/library-parts.");
}

it("asks for a level that can't be reached once, and gives the same credits as the page once everything can be", async () => {
  let reachable = false;
  const fetcher = new AskedFetcher((path) =>
    reachable || !LOW.test(path)
      ? Promise.resolve()
      : Promise.reject(new TypeError("Failed to fetch")),
  );
  const credits = creditsReading(fetcher);

  const partial = await credits.loadReachable();
  const askedOfLow = fetcher.asked.filter((path) => LOW.test(path)).length;
  reachable = true;
  const whole = await credits.loadReachable();

  expect({ askedOfLow, partial: partial.missing, whole: whole.missing }).toEqual({
    askedOfLow: 1,
    partial: ["low LDraw files", "low connector data", "low section vocabulary"],
    whole: [],
  });
  expect(whole).toEqual(await credits.load());
});

it("goes on without a level nobody answers for once the link has been silent for 10 s", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const fetcher = new AskedFetcher((path) =>
    LOW.test(path) ? new Promise(() => undefined) : Promise.resolve(),
  );
  const credits = creditsReading(fetcher);
  let settled = false;

  const loading = credits.loadReachable().finally(() => {
    settled = true;
  });
  await fetcher.idle();
  await vi.advanceTimersByTimeAsync(9_900);
  const settledEarly = settled;
  await vi.advanceTimersByTimeAsync(200);
  const view = await loading;

  expect(settledEarly).toBe(false);
  expect(view.missing).toEqual(["low LDraw files", "low connector data", "low section vocabulary"]);
  expect(view.licenses.length).toBeGreaterThan(0);
});

it.each([
  { stage: "index", held: (path: string) => LOW.test(path) },
  {
    stage: "level files",
    held: (path: string) => LOW.test(path) && !path.startsWith("low/manifest."),
  },
])("gets complete credits on the next export after unanswered $stage", async ({ held }) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  let online = false;
  const libraryAnswer = Promise.withResolvers<void>();
  const fetcher = new AskedFetcher((path) => {
    if (libraryParts(path)) return libraryAnswer.promise;
    return !online && held(path) ? new Promise(() => undefined) : Promise.resolve();
  });
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fetcher);
  const credits = container.get(CREDITS);
  const loader = container.get(PART_BUNDLE_LOADER);
  for (const lod of BUNDLE_LODS.filter((level) => level !== "low")) {
    await loader.importContext(lod);
    await loader.loadConnectivityAttribution(lod);
  }

  const offlineExport = async (): Promise<ReadonlyArray<string>> => {
    const loading = credits.loadReachable();
    await fetcher.idle();
    await vi.advanceTimersByTimeAsync(10_100);
    return (await loading).missing;
  };

  const first = await offlineExport();
  const second = await offlineExport();
  online = true;
  const later = loader.loadLibraryParts("standard");
  await vi.waitFor(() => expect(fetcher.asked.some(libraryParts)).toBe(true));
  const retried = credits.loadReachable();
  let settled = false;
  void retried.finally(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2_000, interval: 10 });
  vi.useRealTimers();
  libraryAnswer.resolve();
  await later;

  const missing = ["low LDraw files", "low connector data", "low section vocabulary"];
  expect([first, second]).toEqual([missing, missing]);
  expect(fetcher.asked.filter(libraryParts)).toHaveLength(1);
  expect(await retried).toEqual(await credits.load());
});

it.each([
  { when: "at once", waitMs: 0 },
  { when: "after the earlier request timed out", waitMs: 60_000 },
])(
  "asks the network afresh $when for credits whose earlier request the browser still holds",
  async ({ waitMs }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const bucket = "https://bucket.test/";
    const held = new Set<string>();
    let online = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const path = url.slice(bucket.length);
      const locked = held.has(url) && init.cache !== "reload";
      if (LOW.test(path) && (!online || locked)) {
        held.add(url);
        return new Promise<Response>(() => undefined);
      }
      return new Response(await readFile(new URL(path, bundleRoot)));
    });
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: bucket, disclaimer: "disclaimer" }));
    container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
    const credits = container.get(CREDITS);
    const loader = container.get(PART_BUNDLE_LOADER);
    for (const lod of BUNDLE_LODS.filter((level) => level !== "low")) {
      await loader.importContext(lod);
      await loader.loadConnectivityAttribution(lod);
    }

    const loading = credits.loadReachable();
    await vi.waitFor(() => expect(held.size).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(10_100);
    const partial = await loading;
    await vi.advanceTimersByTimeAsync(waitMs);
    online = true;
    const retried = credits.loadReachable();
    let settled = false;
    void retried.finally(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(settled).toBe(true), { timeout: 2_000, interval: 10 });
    vi.useRealTimers();

    expect(partial.missing).toContain("low LDraw files");
    expect(await retried).toEqual(await credits.load());
  },
);
