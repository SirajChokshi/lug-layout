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

const origin = location.origin;
const shellUrls = new Set(OFFLINE_SHELL.shell.map((file) => new URL(file, origin).href));
const shellPage = new URL(SHELL_PAGE, origin).href;
const dataRoots = OFFLINE_SHELL.dataRoots.map((root) => new URL(root, origin).href);

function isAppAsset(url: URL): boolean {
  return url.origin === origin && url.pathname.startsWith(APP_ASSETS);
}

function isData(url: string): boolean {
  return dataRoots.some((root) => url.startsWith(root));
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
  const kept = await (await caches.open(cacheName)).match(url);
  if (kept !== undefined || cacheName !== SHELL_CACHE) return kept;
  return caches.match(url);
}

async function cacheFirst(
  request: Request,
  cacheName: string,
  event: LifetimeEvent,
): Promise<Response> {
  const cache = await caches.open(cacheName);
  const kept = await keptFile(cacheName, request.url);
  if (kept !== undefined) return kept;
  const response = await readable(request);
  if (response.ok) event.waitUntil(cache.put(request.url, response.clone()).catch(() => undefined));
  return response;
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

async function keepSeen(urls: readonly string[]): Promise<void> {
  const data = urls.filter(isData);
  const cache = await caches.open(DATA_CACHE);
  await Promise.all(
    data.map(async (url) => {
      if ((await cache.match(url)) !== undefined) return;
      const sameOrigin = new URL(url).origin === origin;
      const response = sameOrigin ? await fetch(url) : await keptRead(url);
      if (response.ok) await cache.put(url, response);
    }),
  ).catch(() => undefined);
}

function seenUrls(data: unknown): readonly string[] {
  if (!Array.isArray(data)) return [];
  return data.filter((url): url is string => typeof url === "string");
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
  (event as unknown as LifetimeEvent).waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(SHELL_PREFIX) && name !== SHELL_CACHE)
            .slice(0, -OLDER_SHELLS_KEPT)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => clients.claim()),
  );
});

addEventListener("fetch", (raw) => {
  const event = raw as unknown as WorkerFetchEvent;
  const { request } = event;
  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    event.respondWith(shellFirstOffline(request));
    return;
  }
  const url = new URL(request.url);
  if (shellUrls.has(url.href) || isAppAsset(url)) {
    event.respondWith(cacheFirst(request, SHELL_CACHE, event));
    return;
  }
  if (isData(url.href)) event.respondWith(cacheFirst(request, DATA_CACHE, event));
});

addEventListener("message", (raw) => {
  const event = raw as unknown as WorkerMessageEvent;
  event.waitUntil(keepSeen(seenUrls(event.data)));
});
