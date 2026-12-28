declare function skipWaiting(): Promise<void>;
declare const clients: { claim(): Promise<void> };

interface LifetimeEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface WorkerFetchEvent extends LifetimeEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}

interface WorkerMessageEvent extends LifetimeEvent {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}

interface ShellManifest {
  readonly version: string;
  readonly shell: readonly string[];
  readonly dataRoots: readonly string[];
}

declare const OFFLINE_SHELL: ShellManifest;

const SHELL_PREFIX = "brr-shell-";
const DATA_CACHE = "brr-offline-data";
const SHELL_CACHE = `${SHELL_PREFIX}${OFFLINE_SHELL.version}`;
const SHELL_PAGE = "/index.html";
const APP_ASSETS = "/assets/";
const NETWORK_WAIT_MS = 4_000;
const OLDER_SHELLS_KEPT = 1;
const LEDGER_FLUSH_MS = 250;

const origin = location.origin;
const shellUrls = new Set(OFFLINE_SHELL.shell.map((file) => new URL(file, origin).href));
const shellPage = new URL(SHELL_PAGE, origin).href;
const readsLedger = new URL("/brr-offline-reads.json", origin).href;
const dataRoots = OFFLINE_SHELL.dataRoots.map((root) => new URL(root, origin).href);
const BUCKET_ADDRESSES = [
  "https://pub-3223db7496e940cc821de2e207245b2f.r2.dev/",
  "https://brickrailroad-parts.chokshi.org/",
] as const;
const bucketAddress = BUCKET_ADDRESSES.find((address) => dataRoots.includes(address));
const otherBucketAddress =
  bucketAddress === undefined
    ? undefined
    : BUCKET_ADDRESSES.find((address) => address !== bucketAddress);

function currentBucketUrl(url: string): string {
  return bucketAddress !== undefined &&
    otherBucketAddress !== undefined &&
    url.startsWith(otherBucketAddress)
    ? `${bucketAddress}${url.slice(otherBucketAddress.length)}`
    : url;
}

function otherBucketUrl(url: string): string | null {
  if (bucketAddress === undefined || otherBucketAddress === undefined) return null;
  if (url.startsWith(bucketAddress)) {
    return `${otherBucketAddress}${url.slice(bucketAddress.length)}`;
  }
  if (url.startsWith(otherBucketAddress)) return currentBucketUrl(url);
  return null;
}

async function readLedger(shellCache: string): Promise<Set<string> | null> {
  const stored = await (await caches.open(shellCache)).match(readsLedger);
  if (stored === undefined) return null;
  const urls: unknown = await stored.json().catch(() => null);
  return new Set(seenList(urls));
}

function seenList(data: unknown): readonly string[] {
  if (!Array.isArray(data)) return [];
  return data.filter((url): url is string => typeof url === "string");
}

async function writeLedger(shellCache: string, urls: Iterable<string>): Promise<void> {
  const cache = await caches.open(shellCache);
  await cache.put(readsLedger, new Response(JSON.stringify([...urls])));
}

let reads: Promise<Set<string>> | null = null;
let ledgerWrites: Promise<void> = Promise.resolve();

function buildReads(): Promise<Set<string>> {
  reads ??= readLedger(SHELL_CACHE).then((known) => known ?? new Set<string>());
  return reads;
}

const unwritten = new Set<string>();
let flushQueued = false;

function noteReads(urls: Iterable<string>): Promise<void> {
  for (const url of urls) unwritten.add(url);
  if (!flushQueued) {
    flushQueued = true;
    ledgerWrites = ledgerWrites
      .then(() => new Promise((resolve) => setTimeout(resolve, LEDGER_FLUSH_MS)))
      .then(async () => {
        flushQueued = false;
        const known = await buildReads();
        for (const url of unwritten) known.add(url);
        unwritten.clear();
        await writeLedger(SHELL_CACHE, known);
      })
      .catch(() => undefined);
  }
  return ledgerWrites;
}

function isAppAsset(url: URL): boolean {
  return url.origin === origin && url.pathname.startsWith(APP_ASSETS);
}

function isData(url: string): boolean {
  const current = currentBucketUrl(url);
  return dataRoots.some((root) => current.startsWith(root));
}

function keptRead(url: string): Promise<Response> {
  return fetch(url, { mode: "cors", credentials: "omit" }).catch(() =>
    fetch(url, { mode: "no-cors", credentials: "omit" }),
  );
}

function readable(request: Request): Promise<Response> {
  return request.mode === "no-cors" ? keptRead(request.url) : fetch(request);
}

async function keptFile(cacheName: string, url: string): Promise<Response | undefined> {
  const cache = await caches.open(cacheName);
  const kept = await cache.match(url);
  if (kept !== undefined) return kept;
  if (cacheName === DATA_CACHE) {
    const other = otherBucketUrl(url);
    return other === null ? undefined : cache.match(other);
  }
  if (cacheName !== SHELL_CACHE) return kept;
  return caches.match(url);
}

const dataWrites = new Map<string, Promise<void>>();
const superseded = new Map<string, () => void>();

function trackDataWrite(url: string, write: Promise<void>): Promise<void> {
  superseded.get(url)?.();
  const replaced = Promise.withResolvers<void>();
  superseded.set(url, replaced.resolve);
  const settled = Promise.race([write, replaced.promise]).finally(() => {
    if (dataWrites.get(url) !== settled) return;
    dataWrites.delete(url);
    superseded.delete(url);
  });
  dataWrites.set(url, settled);
  return settled;
}

type DataClaim = { readonly kept: Response } | { readonly written: () => void };

async function claimDataWrite(url: string, alongside = false): Promise<DataClaim> {
  for (;;) {
    const pending = dataWrites.get(url);
    if (pending !== undefined && !alongside) {
      await pending;
      continue;
    }
    const kept = await keptFile(DATA_CACHE, url);
    if (kept !== undefined) return { kept };
    if (alongside || !dataWrites.has(url)) {
      const written = Promise.withResolvers<void>();
      trackDataWrite(url, written.promise);
      return { written: written.resolve };
    }
  }
}

let opened = false;

async function writesSettled(): Promise<void> {
  while (dataWrites.size > 0) await Promise.all(dataWrites.values());
  if (opened) await resumedPictures();
  await ledgerWrites;
}

async function cacheFirst(
  request: Request,
  cacheName: string,
  event: LifetimeEvent,
): Promise<Response> {
  const cache = await caches.open(cacheName);
  if (cacheName !== DATA_CACHE) {
    const kept = await keptFile(cacheName, request.url);
    if (kept !== undefined) return kept;
    const response = await readable(request);
    if (response.ok)
      event.waitUntil(cache.put(request.url, response.clone()).catch(() => undefined));
    return response;
  }
  const claim = await claimDataWrite(request.url, request.cache === "reload");
  if ("kept" in claim) {
    event.waitUntil(noteReads([request.url]));
    event.waitUntil(keepListedPictures(request.url, claim.kept.clone()));
    return claim.kept;
  }
  const fetching = readable(request);
  try {
    const response = await fetching;
    if (response.ok) {
      event.waitUntil(keepListedPictures(request.url, response.clone()));
      event.waitUntil(
        cache
          .put(request.url, response.clone())
          .then(() => noteReads([request.url]))
          .catch(() => undefined)
          .finally(claim.written),
      );
    } else {
      claim.written();
    }
    return response;
  } catch (error) {
    claim.written();
    throw error;
  }
}

function withinNetworkWait(network: Promise<Response>): Promise<Response> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no network answer")), NETWORK_WAIT_MS);
    network.then(
      (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function shellFirstOffline(request: Request): Promise<Response> {
  const network = fetch(request);
  network.catch(() => undefined);
  const kept = await keptFile(SHELL_CACHE, shellPage);
  if (kept === undefined) return network;
  if (!navigator.onLine) return kept;
  try {
    return await withinNetworkWait(network);
  } catch {
    return kept;
  }
}

async function keepData(urls: readonly string[]): Promise<void> {
  const cache = await caches.open(DATA_CACHE);
  await Promise.all(
    urls.map(async (url) => {
      const claim = await claimDataWrite(url);
      if ("kept" in claim) return;
      const sameOrigin = new URL(url).origin === origin;
      try {
        const response = sameOrigin ? await fetch(url) : await keptRead(url);
        if (!response.ok) return;
        keepListedPictures(url, response.clone());
        await cache.put(url, response);
      } catch {
        return;
      } finally {
        claim.written();
      }
    }),
  )
    .then(() => noteReads(urls))
    .catch(() => undefined);
}

function keepSeen(urls: readonly string[]): Promise<void> {
  return keepData(urls.filter(isData));
}

const BUNDLE_MANIFEST = /\/manifest\.[0-9a-f]+\.json$/u;
const PICTURE_PREFETCHES = 2;
const picturesKept = new Set<string>();
const editorOpened = Promise.withResolvers<void>();
let picturePrefetch: Promise<void> = Promise.resolve();

function openEditor(): void {
  opened = true;
  editorOpened.resolve();
}

function isOpenedMessage(data: unknown): boolean {
  return typeof data === "object" && data !== null && "opened" in data && data.opened === true;
}

async function prefetchPictures(urls: readonly string[]): Promise<void> {
  const pending = [...urls];
  const lane = async (): Promise<void> => {
    for (let url = pending.shift(); url !== undefined; url = pending.shift()) {
      await keepData([url]);
    }
  };
  await Promise.all(Array.from({ length: PICTURE_PREFETCHES }, lane));
}

function listedPictures(manifestUrl: string, manifest: unknown): readonly string[] {
  if (typeof manifest !== "object" || manifest === null || !("thumbnails" in manifest)) return [];
  const { thumbnails } = manifest;
  if (!Array.isArray(thumbnails)) return [];
  return thumbnails.flatMap((thumbnail: unknown) =>
    typeof thumbnail === "object" &&
    thumbnail !== null &&
    "file" in thumbnail &&
    typeof thumbnail.file === "string"
      ? [new URL(thumbnail.file, manifestUrl).href]
      : [],
  );
}

function keepListedPictures(manifestUrl: string, manifest: Response): Promise<void> {
  if (!BUNDLE_MANIFEST.test(new URL(manifestUrl).pathname) || picturesKept.has(manifestUrl)) {
    return Promise.resolve();
  }
  picturesKept.add(manifestUrl);
  const keeping = Promise.all([manifest.json(), editorOpened.promise])
    .then(([parsed]: [unknown, void]) =>
      prefetchPictures(listedPictures(manifestUrl, parsed).filter(isData)),
    )
    .catch(() => {
      picturesKept.delete(manifestUrl);
    });
  picturePrefetch = picturePrefetch.then(() => keeping);
  return keeping;
}

async function resumedPictures(): Promise<void> {
  const data = await caches.open(DATA_CACHE);
  const read = await buildReads();
  const manifests = (await data.keys()).filter(
    (key) => BUNDLE_MANIFEST.test(new URL(key.url).pathname) && read.has(key.url),
  );
  await Promise.all(
    manifests.map(async (key) => {
      const kept = await data.match(key);
      if (kept !== undefined) await keepListedPictures(key.url, kept);
    }),
  );
  await picturePrefetch;
}

const PREPARED_CACHE = "brr-offline-prepared";
const preparedLedger = new URL("/brr-offline-prepared.json", origin).href;
let preparedWrites: Promise<void> = Promise.resolve();

async function readPrepared(): Promise<Map<string, string[]>> {
  if (!(await caches.has(PREPARED_CACHE))) return new Map();
  const stored = await (await caches.open(PREPARED_CACHE)).match(preparedLedger);
  if (stored === undefined) return new Map();
  const value: unknown = await stored.json();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("The list of files prepared for offline use couldn't be read.");
  }
  return new Map(Object.entries(value).map(([world, urls]) => [world, [...seenList(urls)]]));
}

function keepPrepared(world: string, urls: readonly string[], replace: boolean): Promise<void> {
  const write = preparedWrites.then(async () => {
    const prepared = await readPrepared();
    const before = replace ? [] : (prepared.get(world) ?? []);
    prepared.set(world, [...new Set([...before, ...urls])]);
    const cache = await caches.open(PREPARED_CACHE);
    await cache.put(preparedLedger, new Response(JSON.stringify(Object.fromEntries(prepared))));
  });
  preparedWrites = write.catch(() => undefined);
  return write;
}

function changesBucket(urls: Iterable<string>): boolean {
  return [...urls].some((url) => currentBucketUrl(url) !== url);
}

async function moveBucketData(previous: string | undefined): Promise<void> {
  if (bucketAddress === undefined || otherBucketAddress === undefined) return;
  const data = await caches.open(DATA_CACHE);
  const entries = await data.keys();
  const moving = entries.filter((entry) => entry.url.startsWith(otherBucketAddress));
  const prepared = await readPrepared();
  const current = await buildReads();
  const earlier = previous === undefined ? null : await readLedger(previous);
  if (changesBucket([...prepared.values()].flat())) {
    const moved = [...prepared].map(([world, urls]) => [
      world,
      [...new Set(urls.map(currentBucketUrl))],
    ]);
    const cache = await caches.open(PREPARED_CACHE);
    await cache.put(preparedLedger, new Response(JSON.stringify(Object.fromEntries(moved))));
  }
  if (changesBucket(current)) {
    const moved = [...current].map(currentBucketUrl);
    current.clear();
    for (const url of moved) current.add(url);
    await writeLedger(SHELL_CACHE, current);
  }
  if (previous !== undefined && earlier !== null && changesBucket(earlier)) {
    await writeLedger(previous, new Set([...earlier].map(currentBucketUrl)));
  }

  const existing = new Set(entries.map((entry) => entry.url));
  for (const entry of moving) {
    const target = currentBucketUrl(entry.url);
    try {
      if (!existing.has(target)) {
        const kept = await data.match(entry);
        if (kept === undefined) continue;
        try {
          await data.put(target, kept.clone());
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "QuotaExceededError") throw error;
          const body = await kept.blob();
          const copy = (): Response =>
            new Response(body, {
              status: kept.status,
              statusText: kept.statusText,
              headers: kept.headers,
            });
          const moved = copy();
          await data.delete(entry);
          try {
            await data.put(target, moved);
          } catch (failure) {
            await data.put(entry.url, copy());
            throw failure;
          }
        }
        existing.add(target);
      }
      await data.delete(entry);
    } catch {
      continue;
    }
  }
}

async function boundData(previous: string | undefined): Promise<void> {
  await moveBucketData(previous);
  const prepared = [...(await readPrepared()).values()].flat();
  const data = await caches.open(DATA_CACHE);
  const entries = await data.keys();
  const current = await buildReads();
  const earlier = previous === undefined ? null : await readLedger(previous);
  if (previous !== undefined && earlier === null) {
    await writeLedger(
      previous,
      entries.map((entry) => entry.url),
    );
    await writeLedger(SHELL_CACHE, current);
    return;
  }
  if (previous === undefined && current.size === 0 && entries.length > 0) {
    for (const entry of entries) current.add(entry.url);
    await writeLedger(SHELL_CACHE, current);
    return;
  }
  const kept = new Set([...current, ...(earlier ?? []), ...prepared].map(currentBucketUrl));
  await writeLedger(SHELL_CACHE, current);
  await Promise.all(
    entries
      .filter((entry) => !kept.has(currentBucketUrl(entry.url)))
      .map((entry) => data.delete(entry)),
  );
}

async function retireOldBuilds(): Promise<void> {
  const shells = (await caches.keys()).filter((name) => name.startsWith(SHELL_PREFIX));
  const older = shells.filter((name) => name !== SHELL_CACHE);
  const previous = older.at(-OLDER_SHELLS_KEPT);
  const cleanup = preparedWrites.then(() => boundData(previous));
  preparedWrites = cleanup.catch(() => undefined);
  await cleanup;
  await Promise.all(older.slice(0, -OLDER_SHELLS_KEPT).map((name) => caches.delete(name)));
}

addEventListener("install", (event) => {
  (event as unknown as LifetimeEvent).waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        cache.addAll([...shellUrls].map((url) => new Request(url, { cache: "reload" }))),
      )
      .then(() => skipWaiting()),
  );
});

addEventListener("activate", (event) => {
  (event as unknown as LifetimeEvent).waitUntil(retireOldBuilds().then(() => clients.claim()));
});

let handedOff: Promise<void> = Promise.resolve();

function pendingAssets(
  data: unknown,
): ReadonlyArray<{ url: string; bytes: Uint8Array<ArrayBuffer> }> | null {
  if (
    typeof data !== "object" ||
    data === null ||
    !("keepPendingAssets" in data) ||
    !Array.isArray(data.keepPendingAssets)
  )
    return null;
  const files: Array<{ url: string; bytes: Uint8Array<ArrayBuffer> }> = [];
  for (const file of data.keepPendingAssets as unknown[]) {
    if (
      typeof file === "object" &&
      file !== null &&
      "url" in file &&
      typeof file.url === "string" &&
      isData(file.url) &&
      "bytes" in file &&
      file.bytes instanceof Uint8Array &&
      file.bytes.buffer instanceof ArrayBuffer
    ) {
      files.push({ url: file.url, bytes: new Uint8Array(file.bytes) });
    }
  }
  return files;
}

async function keepPendingAssets(
  files: ReadonlyArray<{ url: string; bytes: Uint8Array<ArrayBuffer> }>,
): Promise<void> {
  const cache = await caches.open(DATA_CACHE);
  await Promise.all(
    files.map(async ({ url, bytes }) => {
      const claim = await claimDataWrite(url);
      if ("kept" in claim) return;
      try {
        await cache.put(url, new Response(bytes));
      } catch {
        return;
      } finally {
        claim.written();
      }
    }),
  );
  await noteReads(files.map((file) => file.url));
}

addEventListener("fetch", (raw) => {
  const event = raw as unknown as WorkerFetchEvent;
  const { request } = event;
  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    event.respondWith(handedOff.then(() => shellFirstOffline(request)));
    return;
  }
  const url = new URL(request.url);
  if (shellUrls.has(url.href) || isAppAsset(url)) {
    event.respondWith(cacheFirst(request, SHELL_CACHE, event));
    return;
  }
  if (isData(url.href))
    event.respondWith(handedOff.then(() => cacheFirst(request, DATA_CACHE, event)));
});

function preparedUrls(data: unknown): readonly string[] | null {
  if (typeof data !== "object" || data === null || !("prepareOffline" in data)) return null;
  return seenList(data.prepareOffline).filter(isData);
}

addEventListener("message", (raw) => {
  const event = raw as unknown as WorkerMessageEvent;
  const [reply] = event.ports;
  const pending = pendingAssets(event.data);
  if (pending !== null) {
    handedOff = handedOff.then(() => keepPendingAssets(pending)).catch(() => undefined);
    event.waitUntil(handedOff);
    return;
  }
  const prepared = preparedUrls(event.data);
  if (prepared !== null && reply !== undefined) {
    const message = event.data as {
      readonly prepareOffline: unknown;
      readonly world?: unknown;
      readonly replace?: unknown;
    };
    let noted: Promise<void> = Promise.resolve();
    if (typeof message.world === "string") {
      const requested = seenList(message.prepareOffline);
      noted =
        requested.length === prepared.length
          ? keepPrepared(message.world, prepared, message.replace === true)
          : Promise.reject(new Error("Some files can't be kept for offline use."));
    }
    event.waitUntil(
      noted.then(
        () => reply.postMessage({ cache: SHELL_CACHE, shell: [...shellUrls] }, []),
        (error: unknown) =>
          reply.postMessage(
            {
              error:
                error instanceof Error && error.name === "QuotaExceededError"
                  ? "This browser's storage for the site is full."
                  : "The browser couldn't record these files for offline use. Try again.",
            },
            [],
          ),
      ),
    );
    return;
  }
  if (isOpenedMessage(event.data)) {
    openEditor();
    event.waitUntil(resumedPictures().catch(() => undefined));
    return;
  }
  const kept = keepSeen(seenList(event.data));
  event.waitUntil(
    reply === undefined ? kept : kept.then(writesSettled).then(() => reply.postMessage(true, [])),
  );
});
