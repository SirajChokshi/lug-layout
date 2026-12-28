import { assetCacheWrites, type IEditor, type IStarterWorlds } from "@brr/client";

const RESOURCE_TIMING_ENTRIES = 10_000;
const OPENED = { opened: true } as const;

type OpeningEditor = Pick<IEditor, "snapshot" | "subscribe">;
type Welcome = Pick<IStarterWorlds, "view" | "subscribe">;

function keepResources(urls: readonly string[]): void {
  const controller = navigator.serviceWorker.controller;
  if (controller === null || urls.length === 0) return;
  controller.postMessage(urls, []);
}

function fetchedBeforeWorker(entries: readonly PerformanceEntry[]): readonly string[] {
  return entries
    .filter(
      (entry): entry is PerformanceResourceTiming =>
        entry instanceof PerformanceResourceTiming &&
        entry.workerStart === 0 &&
        entry.name.startsWith("http"),
    )
    .map((entry) => entry.name);
}

function tellEditorOpened(): void {
  navigator.serviceWorker.controller?.postMessage(OPENED, []);
}

function keepSeenResources(): void {
  keepResources(fetchedBeforeWorker(performance.getEntriesByType("resource")));
  tellEditorOpened();
}

function keepLaterResources(): void {
  new PerformanceObserver((list) => {
    keepResources(fetchedBeforeWorker(list.getEntries()));
  }).observe({ type: "resource" });
}

export function registerOfflineWorker(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register(new URL("./offline-worker.ts", import.meta.url), {
    type: "module",
    scope: "/",
    updateViaCache: "none",
  });
}

async function register(): Promise<void> {
  navigator.serviceWorker.addEventListener("controllerchange", keepSeenResources);
  await registerOfflineWorker();
  (await navigator.serviceWorker.ready).active?.postMessage(OPENED, []);
  keepSeenResources();
}

function worldOpen(editor: OpeningEditor, welcome: Welcome): boolean {
  const { status, opening, world } = editor.snapshot();
  const starter = welcome.view();
  return (
    status === "ready" &&
    opening === null &&
    world !== null &&
    !starter.open &&
    starter.opening === null
  );
}

function whenWorldOpens(editor: OpeningEditor, welcome: Welcome, opened: () => void): void {
  let waiting = true;
  const check = (): void => {
    if (!waiting || !worldOpen(editor, welcome)) return;
    waiting = false;
    stopEditor();
    stopWelcome();
    opened();
  };
  const stopEditor = editor.subscribe(check);
  const stopWelcome = welcome.subscribe(check);
  check();
}

export function keepEditorOffline(editor: OpeningEditor, welcome: Welcome): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  performance.setResourceTimingBufferSize(RESOURCE_TIMING_ENTRIES);
  window.addEventListener("pagehide", handOffPendingWrites);
  void navigator.serviceWorker.ready.then((registration) => {
    activeWorker = registration.active;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") handOffPendingWrites();
  });
  whenWorldOpens(editor, welcome, () => {
    tellEditorOpened();
    keepLaterResources();
    register().catch(() => undefined);
  });
}

let activeWorker: ServiceWorker | null = null;

function handOffPendingWrites(): void {
  const worker = navigator.serviceWorker.controller ?? activeWorker;
  if (!worker) return;
  const files: Array<{ url: string; bytes: Uint8Array<ArrayBuffer> }> = [];
  for (const file of assetCacheWrites.files()) {
    if (file.url === null) continue;
    files.push({ url: new URL(file.url, location.href).href, bytes: file.bytes });
  }
  if (files.length > 0) worker.postMessage({ keepPendingAssets: files }, []);
}
