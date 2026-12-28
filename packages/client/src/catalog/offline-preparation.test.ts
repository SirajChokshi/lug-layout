import { packSortedPaths } from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfflinePreparation, type OfflinePreparationDeps } from "./offline-preparation.ts";

const ORIGIN = "https://brr.test";
const encoder = new TextEncoder();
const SOURCE = { kind: "github-mirror", repo: "ldraw/mirror", commit: "abc", root: "" };
const WORKER_SOURCE = stripTypeScriptTypes(
  readFileSync(new URL("../../../../apps/web/src/offline-worker.ts", import.meta.url), "utf8"),
);

function hash(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

type CacheKey = string | Request;

function keyOf(key: CacheKey): string {
  return new URL(typeof key === "string" ? key : key.url, ORIGIN).href;
}

class MemoryCache {
  readonly entries = new Map<string, string>();

  constructor(
    private readonly name: string,
    private readonly storage: MemoryCaches,
  ) {}

  match(key: CacheKey): Promise<Response | undefined> {
    const body = this.entries.get(keyOf(key));
    return Promise.resolve(body === undefined ? undefined : new Response(body));
  }

  async put(key: CacheKey, response: Response): Promise<void> {
    const url = keyOf(key);
    const body = await response.text();
    this.storage.beforePut?.(this.name, url);
    this.entries.set(url, body);
  }

  async addAll(requests: readonly Request[]): Promise<void> {
    for (const request of requests) this.entries.set(request.url, "editor");
  }

  delete(key: CacheKey): Promise<boolean> {
    return Promise.resolve(this.entries.delete(keyOf(key)));
  }

  keys(): Promise<Request[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => new Request(url)));
  }
}

class MemoryCaches {
  readonly all = new Map<string, MemoryCache>();
  beforePut: ((cache: string, url: string) => void) | null = null;

  open(name: string): Promise<MemoryCache> {
    let cache = this.all.get(name);
    if (cache === undefined) {
      cache = new MemoryCache(name, this);
      this.all.set(name, cache);
    }
    return Promise.resolve(cache);
  }

  has(name: string): Promise<boolean> {
    return Promise.resolve(this.all.has(name));
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.all.keys()]);
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.all.delete(name));
  }

  async match(key: CacheKey): Promise<Response | undefined> {
    for (const cache of this.all.values()) {
      const found = await cache.match(key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function setup() {
  const caches = new MemoryCaches();
  const files = new Map<string, string>();
  const requests: string[] = [];
  const cacheModes: RequestCache[] = [];
  const assets = new Map<string, Uint8Array<ArrayBuffer>>();
  const add = (path: string, body: string): string => {
    const url = new URL(path, ORIGIN).href;
    files.set(url, body);
    return url;
  };
  const addressed = (stem: string, extension: string, body: string): string => {
    const file = `${stem}.${hash(body).slice(0, 16)}.${extension}`;
    add(`/bundle/standard/${file}`, body);
    return file;
  };

  const listing = JSON.stringify({
    format: 3,
    source: SOURCE,
    files: packSortedPaths(["parts/3001.dat"]),
    texts: {},
  });
  const libraryFiles = { file: addressed("library-files", "json", listing), sha256: hash(listing) };
  const parts = Array.from({ length: 20 }, (_, index) =>
    addressed(`part-${String(index)}`, "glb", `part ${String(index)}`),
  );
  const connectors = (kind: string): { file: string } => ({
    file: addressed(
      kind,
      "json",
      JSON.stringify({
        package: kind,
        licenses: [],
        attribution: [],
        source: SOURCE,
        parts: {},
      }),
    ),
  });
  const manifest = {
    bundleVersion: "0123456789abcdef",
    unit: "LDU",
    upAxis: "+Y",
    lod: "standard",
    source: SOURCE,
    studPrimitives: [],
    colors: [],
    models: [],
    catalogParts: [],
    modified: "",
    disclaimer: "",
    inputs: {
      ldraw: SOURCE,
      omr: SOURCE,
      lockSha256: "0".repeat(64),
      paletteSha256: "0".repeat(64),
    },
    trackCatalog: { n: 16, pieces: [] },
    trackShapes: [],
    tablePlane: { depthBelowTopLdu: 8 },
    levelCrossing: { systems: [], ramps: [] },
    pierCourses: { courses: [], stacks: [], caps: [], capStacks: [] },
    compiler: {
      unofficialAllowlist: [],
      sectionVocabulary: { file: "vocabulary", sha256: "0".repeat(64) },
      cavityProbe: "p/stud.dat",
      libraryFiles,
    },
    connectors: connectors("connectors"),
    connectivity: connectors("connectivity"),
    crosswalk: { file: "crosswalk.json" },
    partTable: { file: addressed("parts", "json", '{"parts":[]}') },
    creditTable: { file: "credits.json" },
    thumbnails: [],
    joiningParts: parts,
  };
  add("/bundle/standard/manifest.json", JSON.stringify(manifest));
  add("/bundle/far/manifest.json", JSON.stringify({ ...manifest, lod: "far", joiningParts: [] }));
  add(`/bundle/far/${manifest.partTable.file}`, '{"parts":[]}');
  const kitPart = add(
    "https://raw.githubusercontent.com/ldraw/mirror/abc/parts/3001.dat",
    "0 Brick",
  );
  const incidental = add("/bundle/standard/incidental.txt", "incidental");

  let version = 0;
  let worker: {
    postMessage(data: unknown, ports: MessagePort[]): void;
  };
  let dispatch: (type: string, event?: object) => Promise<void>;
  const control = {
    failRetention: false,
    dropRetention: false,
    onRetention: null as (() => Promise<void>) | null,
    onFetch: null as ((url: string, signal: AbortSignal) => Promise<void>) | null,
    club: "none" as "none" | "unreadable" | "throws",
    kits: true,
  };

  let bucket: string | null = null;
  const startWorker = async (nextBucket: string | null = bucket): Promise<void> => {
    bucket = nextBucket;
    version++;
    const listeners = new Map<string, (event: unknown) => void>();
    const shell = [`${ORIGIN}/index.html`];
    runInNewContext(WORKER_SOURCE, {
      OFFLINE_SHELL: {
        version: String(version),
        shell,
        dataRoots: [
          "/bundle/",
          "https://raw.githubusercontent.com/",
          ...(bucket === null ? [] : [bucket]),
        ],
      },
      caches,
      location: { origin: ORIGIN },
      URL,
      Request,
      Response,
      Headers,
      Uint8Array,
      ArrayBuffer,
      setTimeout,
      clearTimeout,
      Promise,
      Map,
      Set,
      navigator: { onLine: true },
      fetch: globalThis.fetch,
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
      addEventListener: (type: string, listener: (event: unknown) => void) =>
        listeners.set(type, listener),
    });
    dispatch = async (type, event = {}) => {
      const pending: Promise<unknown>[] = [];
      listeners.get(type)?.({
        ...event,
        waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      });
      await Promise.all(pending);
    };
    const current = dispatch;
    worker = {
      postMessage(data, ports) {
        const retaining = typeof data === "object" && data !== null && "world" in data;
        if (retaining && control.dropRetention) return;
        void (async () => {
          if (retaining) await control.onRetention?.();
          await current("message", { data, ports });
        })();
      },
    };
    await dispatch("install");
    await dispatch("activate");
  };

  const fetchFile = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    cacheModes.push(init?.cache ?? (input instanceof Request ? input.cache : "default"));
    const signal = init?.signal ?? new AbortController().signal;
    await control.onFetch?.(url, signal);
    signal.throwIfAborted();
    const body = files.get(url);
    return Promise.resolve(
      body === undefined ? new Response("", { status: 404 }) : new Response(body),
    );
  };
  vi.stubGlobal("fetch", fetchFile);
  vi.stubGlobal("caches", caches);
  vi.stubGlobal("document", { baseURI: `${ORIGIN}/` });
  await startWorker();
  vi.stubGlobal("navigator", {
    onLine: true,
    serviceWorker: {
      getRegistration: () => Promise.resolve({ active: worker }),
    },
    storage: { persist: () => Promise.resolve(true), persisted: () => Promise.resolve(true) },
  });

  caches.beforePut = (cache, url) => {
    if (control.failRetention && cache === "brr-offline-prepared") {
      throw new Error(`Couldn't write ${url}`);
    }
  };

  const kitModel = {
    name: "kit.ldr",
    bytes: encoder.encode("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
  };
  const deps = {
    editor: {
      snapshot: () => ({
        world: { id: "world", name: "Show", save: "saved" },
        unsavedEdits: false,
        readOnly: false,
      }),
      saveWorld: () => Promise.resolve(),
      keepStoredWorld: () => Promise.resolve(),
    },
    worlds: {
      peek: () => Promise.resolve({ ok: true, value: { manifest: { name: "Show" }, shards: [] } }),
      importedFile: () => Promise.resolve(undefined),
      kits: () => Promise.resolve(control.kits ? [{ id: "kit", name: "Saved kit" }] : []),
      kitArchive: () => Promise.resolve(encoder.encode("kit")),
      readArchive: () => Promise.resolve({ ok: true, value: { imports: [kitModel] } }),
      readPlanArchive: () => Promise.resolve({ ok: false, issues: [] }),
    },
    assets: { get: (key: string) => Promise.resolve(assets.get(key)) },
    club: {
      read: () => {
        if (control.club === "throws") return Promise.reject(new Error("Club storage failed"));
        return Promise.resolve(
          control.club === "unreadable" ? { ok: false, issues: [] } : { ok: true, value: null },
        );
      },
      bytes: () => Promise.resolve(null),
    },
    importer: { studioSource: () => Promise.reject(new Error("unused")) },
    bundleBaseUrl: `${ORIGIN}/bundle/`,
    manifestFile: "manifest.json",
    libraryBakeBaseUrl: null,
    libraryConnectorsBaseUrl: null,
    shadowLibraryBaseUrl: null,
    ldrawLibraryBaseUrl: null,
    registerWorker: null,
  } as unknown as OfflinePreparationDeps;
  const preparation = new OfflinePreparation(deps);
  const data = await caches.open("brr-offline-data");
  return {
    preparation,
    control,
    caches,
    data,
    files,
    requests,
    cacheModes,
    assets,
    parts: parts.map((file) => `${ORIGIN}/bundle/standard/${file}`),
    partFiles: parts,
    kitPart,
    incidental,
    startWorker,
    handOff: (url: string, body: string): Promise<void> =>
      dispatch("message", {
        data: { keepPendingAssets: [{ url, bytes: encoder.encode(body) }] },
        ports: [],
      }),
    settleWrites: (): Promise<void> => {
      const channel = new MessageChannel();
      const settled = new Promise<void>((resolve) => {
        channel.port1.addEventListener("message", () => resolve(), { once: true });
        channel.port1.start();
      });
      void dispatch("message", { data: [], ports: [channel.port2] });
      return settled;
    },
    fetchOffline: async (url: string, init?: RequestInit): Promise<Response | undefined> => {
      let response: Promise<Response> | undefined;
      await dispatch("fetch", {
        request: new Request(url, init),
        respondWith: (value: Promise<Response>) => {
          response = value;
        },
      });
      return response;
    },
    report: () => {
      const view = preparation.view();
      if (view.report === null) throw new Error(`No report: ${view.error ?? "unknown"}`);
      return view.report;
    },
  };
}

describe("offline preparation", () => {
  it.each(["none", "unreadable", "throws"] as const)(
    "downloads saved kits' parts when the club library is %s",
    async (club) => {
      const s = await setup();
      s.control.club = club;
      await s.preparation.download();
      expect(await s.data.match(s.kitPart)).toBeDefined();
      expect(s.report().missing.map((item) => item.id)).toEqual(club === "none" ? [] : ["club"]);
      expect(s.report().ready).toBe(club === "none");

      await s.data.delete(s.kitPart);
      await s.preparation.check();
      expect(s.report().missing.map((item) => item.id)).toContain(s.kitPart);
    },
  );

  it("keeps prepared files across app updates and removes incidental files", async () => {
    const s = await setup();
    await s.preparation.download();
    expect(s.report().missing).toEqual([]);
    await s.data.put(s.incidental, new Response("incidental"));

    await s.startWorker();
    await s.startWorker();
    await s.startWorker();

    expect(await s.data.match(s.kitPart)).toBeDefined();
    for (const part of s.parts) expect(await s.data.match(part)).toBeDefined();
    expect(await s.data.match(s.incidental)).toBeUndefined();
    await s.preparation.check();
    expect(s.report().ready).toBe(true);
  });

  it("serves parts handed off on an early reload beside the prepared files", async () => {
    const s = await setup();
    await s.preparation.download();
    s.files.clear();

    const handed = s.handOff(s.incidental, "handed off");
    const served = await s.fetchOffline(s.incidental);
    await handed;

    expect(await served?.text()).toBe("handed off");
    await s.preparation.check();
    expect(s.report().ready).toBe(true);
  });

  it("shares a pending download with ordinary requests and lets a restarted one fetch its own copy", async () => {
    const s = await setup();
    s.control.onFetch = () => new Promise(() => undefined);
    void s.fetchOffline(s.incidental);
    await vi.waitFor(() => expect(s.requests).toEqual([s.incidental]));
    const waiting = s.fetchOffline(s.incidental);
    const answer = Promise.withResolvers<void>();
    s.control.onFetch = () => answer.promise;
    const restarted = s.fetchOffline(s.incidental, { cache: "reload" });
    await vi.waitFor(() => expect(s.cacheModes).toEqual(["default", "reload"]));

    let settled = false;
    const settling = s.settleWrites().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const settledEarly = settled;
    answer.resolve();
    await settling;

    expect(settledEarly).toBe(false);
    expect(await (await s.data.match(s.incidental))?.text()).toBe("incidental");
    expect(await (await restarted)?.text()).toBe("incidental");
    expect(await (await waiting)?.text()).toBe("incidental");
    expect(await (await s.fetchOffline(s.incidental))?.text()).toBe("incidental");
    expect(s.cacheModes).toEqual(["default", "reload"]);
  });

  it("isn't ready when the browser fails to record retention, and can retry", async () => {
    const s = await setup();
    s.control.failRetention = true;
    await s.preparation.download();
    expect(s.report().ready).toBe(false);
    expect(s.report().missing.map((item) => item.id)).toEqual(["retention"]);

    s.control.failRetention = false;
    await s.preparation.download();
    expect(s.report().ready).toBe(true);
  });

  it("isn't ready when the editor doesn't confirm retention", async () => {
    const s = await setup();
    s.control.dropRetention = true;
    const original = globalThis.setTimeout;
    let retentionTimers = 0;
    vi.stubGlobal("setTimeout", (callback: () => void, delay?: number) => {
      if (delay === 10_000) retentionTimers++;
      return original(callback, delay === 10_000 && retentionTimers > 1 ? 0 : delay);
    });
    await s.preparation.download();
    expect(s.report().ready).toBe(false);
    expect(s.report().missing.map((item) => item.id)).toEqual(["retention"]);
  });

  it("copies files from the evictable asset cache into offline storage", async () => {
    const s = await setup();
    const file = s.partFiles[0] ?? "";
    const url = s.parts[0] ?? "";
    s.assets.set(`standard/${file}`, encoder.encode("part 0"));
    await s.preparation.download();
    expect(s.report().ready).toBe(true);
    expect(s.requests).not.toContain(url);
    s.assets.clear();
    expect(await (await s.data.match(url))?.text()).toBe("part 0");
  });

  it("reports editor and library files removed before the final check", async () => {
    const s = await setup();
    s.control.onRetention = async () => {
      await s.caches.delete("brr-shell-1");
      await s.data.delete(s.kitPart);
    };
    await s.preparation.download();
    expect(s.report().ready).toBe(false);
    expect(
      s
        .report()
        .missing.map((item) => item.id)
        .toSorted(),
    ).toEqual([`${ORIGIN}/index.html`, s.kitPart].toSorted());
  });

  it("stops downloading when storage is full", async () => {
    const s = await setup();
    const first = s.parts[0];
    let requestsAtFailure: number | null = null;
    s.caches.beforePut = (_cache, url) => {
      if (url === first) {
        requestsAtFailure ??= s.requests.length;
        throw new DOMException("full", "QuotaExceededError");
      }
    };
    await s.preparation.download();
    expect(s.report().ready).toBe(false);
    expect(s.report().missing.some((item) => item.id === "storage-full")).toBe(true);
    expect(requestsAtFailure).not.toBeNull();
    expect(s.requests).toHaveLength(requestsAtFailure ?? -1);
    expect(s.requests).not.toContain(s.kitPart);

    s.caches.beforePut = null;
    await s.preparation.download();
    expect(s.report().ready).toBe(true);
  });

  it("cancels a download, keeps downloaded files, and resumes on retry", async () => {
    const s = await setup();
    const blocked = s.parts[10] ?? "";
    const { promise: waiting, resolve: reached } = Promise.withResolvers<void>();
    s.control.onFetch = async (url, signal) => {
      if (url !== blocked) return;
      reached();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    };
    const downloading = s.preparation.download();
    await waiting;
    s.preparation.cancel();
    await downloading;
    expect(s.report().ready).toBe(false);
    expect(s.report().cancelled).toBe(true);
    expect(s.preparation.view().phase).toBe("idle");
    expect(s.requests).not.toContain(s.kitPart);
    const kept = s.parts[0] ?? "";
    expect(await s.data.match(kept)).toBeDefined();

    s.control.onFetch = null;
    s.requests.length = 0;
    await s.preparation.download();
    expect(s.report().ready).toBe(true);
    expect(s.requests).not.toContain(kept);
  });

  it("keeps prepared files available offline when the part bucket changes address", async () => {
    const s = await setup();
    const oldBucket = "https://pub-3223db7496e940cc821de2e207245b2f.r2.dev/";
    const newBucket = "https://brickrailroad-parts.chokshi.org/";
    const path = "standard/part.0123456789abcdef.glb";
    await s.startWorker(oldBucket);
    await s.data.put(`${oldBucket}${path}`, new Response("saved part"));
    const prepared = await s.caches.open("brr-offline-prepared");
    await prepared.put(
      `${ORIGIN}/brr-offline-prepared.json`,
      new Response(JSON.stringify({ world: [`${oldBucket}${path}`] })),
    );

    await s.startWorker(newBucket);
    await s.startWorker();
    await s.startWorker();

    s.requests.length = 0;
    expect(await (await s.fetchOffline(`${newBucket}${path}`))?.text()).toBe("saved part");
    expect(await (await s.fetchOffline(`${oldBucket}${path}`))?.text()).toBe("saved part");
    expect(s.requests).toEqual([]);
    expect(await s.data.match(`${oldBucket}${path}`)).toBeUndefined();
    expect(await (await prepared.match(`${ORIGIN}/brr-offline-prepared.json`))?.json()).toEqual({
      world: [`${newBucket}${path}`],
    });
  });
});
