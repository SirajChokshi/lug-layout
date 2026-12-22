function keepSeenResources(): void {
  const controller = navigator.serviceWorker.controller;
  if (controller === null) return;
  const urls = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((url) => url.startsWith("http"));
  controller.postMessage(urls, []);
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
  if (document.readyState === "complete") startOffline();
  else addEventListener("load", startOffline, { once: true });
}
