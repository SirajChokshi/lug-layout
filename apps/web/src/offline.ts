const RESOURCE_TIMING_ENTRIES = 10_000;

function keepResources(urls: readonly string[]): void {
  const controller = navigator.serviceWorker.controller;
  if (controller === null || urls.length === 0) return;
  controller.postMessage(urls, []);
}

function keepSeenResources(): void {
  keepResources(
    performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((url) => url.startsWith("http")),
  );
}

function keepLaterResources(): void {
  performance.setResourceTimingBufferSize(RESOURCE_TIMING_ENTRIES);
  new PerformanceObserver((list) => {
    keepResources(list.getEntries().map((entry) => entry.name));
  }).observe({ type: "resource" });
}

async function register(): Promise<void> {
  await navigator.serviceWorker.register(new URL("./offline-worker.ts", import.meta.url), {
    type: "module",
    scope: "/",
    updateViaCache: "none",
  });
  navigator.serviceWorker.addEventListener("controllerchange", keepSeenResources);
  keepSeenResources();
}

function startOffline(): void {
  register().catch(() => undefined);
}

export function keepEditorOffline(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  keepLaterResources();
  if (document.readyState === "complete") startOffline();
  else addEventListener("load", startOffline, { once: true });
}
