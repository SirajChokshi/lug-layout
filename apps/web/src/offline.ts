const RESOURCE_TIMING_ENTRIES = 10_000;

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

let editorHasOpened = false;

function tellEditorOpened(): void {
  if (!editorHasOpened) return;
  navigator.serviceWorker.controller?.postMessage({ opened: true }, []);
}

function editorOpened(editor: Element): boolean {
  return (
    editor.getAttribute("data-status") === "ready" &&
    editor.getAttribute("data-opening") === "" &&
    (editor.getAttribute("data-world") ?? "") !== "" &&
    editor.querySelector(".welcome") === null
  );
}

function whenEditorOpens(): void {
  const watch = (): void => {
    const editor = document.querySelector(".editor");
    if (editor === null) {
      requestAnimationFrame(watch);
      return;
    }
    const check = (): void => {
      if (editorHasOpened || !editorOpened(editor)) return;
      editorHasOpened = true;
      observer.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(tellEditorOpened));
    };
    const observer = new MutationObserver(check);
    observer.observe(editor, {
      attributes: true,
      attributeFilter: ["data-status", "data-opening", "data-world"],
      childList: true,
      subtree: true,
    });
    check();
  };
  watch();
}

function keepSeenResources(): void {
  keepResources(fetchedBeforeWorker(performance.getEntriesByType("resource")));
  tellEditorOpened();
}

function keepLaterResources(): void {
  performance.setResourceTimingBufferSize(RESOURCE_TIMING_ENTRIES);
  new PerformanceObserver((list) => {
    keepResources(fetchedBeforeWorker(list.getEntries()));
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
  whenEditorOpens();
  if (document.readyState === "complete") startOffline();
  else addEventListener("load", startOffline, { once: true });
}
