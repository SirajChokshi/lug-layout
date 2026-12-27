declare function skipWaiting(): Promise<void>;
declare const clients: { claim(): Promise<void> };

interface LifetimeEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface WorkerFetchEvent extends LifetimeEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}

declare const CHECKLIST_SHELL: { readonly version: string; readonly files: readonly string[] };

const PREFIX = "brr-setup-checklist-";
const CACHE = `${PREFIX}${CHECKLIST_SHELL.version}`;
const PAGE = "/setup-checklist/";
const files = new Set(CHECKLIST_SHELL.files.map((file) => new URL(file, location.origin).href));

async function keep(cache: Cache, url: string): Promise<void> {
  const response = await fetch(url, { cache: "reload" });
  if (!response.ok) throw new Error(`Couldn't save ${url} for offline use.`);
  await cache.put(
    url,
    new Response(await response.arrayBuffer(), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }),
  );
}

addEventListener("install", (event) => {
  (event as unknown as LifetimeEvent).waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.all([...files].map((url) => keep(cache, url))))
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
            .filter((name) => name.startsWith(PREFIX) && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => clients.claim()),
  );
});

async function cached(url: string): Promise<Response | undefined> {
  return (await caches.open(CACHE)).match(url);
}

addEventListener("fetch", (raw) => {
  const event = raw as unknown as WorkerFetchEvent;
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (request.mode === "navigate" && url.pathname.startsWith(PAGE)) {
    event.respondWith(
      cached(new URL(PAGE, location.origin).href).then((kept) => kept ?? fetch(request)),
    );
  } else if (files.has(url.href)) {
    event.respondWith(cached(url.href).then((kept) => kept ?? fetch(request)));
  }
});
