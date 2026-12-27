import { SETUP_CHECKLIST_PATH } from "./setup-checklist-store.ts";

function activated(worker: ServiceWorker): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      if (worker.state === "activated") {
        worker.removeEventListener("statechange", check);
        resolve();
      } else if (worker.state === "redundant") {
        worker.removeEventListener("statechange", check);
        reject(new Error("The setup checklist couldn't be saved for offline use."));
      }
    };
    worker.addEventListener("statechange", check);
    check();
  });
}

async function checklistRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  const scope = new URL(SETUP_CHECKLIST_PATH, location.origin).href;
  const registration = await navigator.serviceWorker.getRegistration(scope);
  return registration?.scope === scope ? registration : undefined;
}

export async function setupChecklistOfflineReady(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("caches" in globalThis)) return false;
  const registration = await checklistRegistration();
  if (!registration?.active) return false;
  const kept = await caches.match(new URL(SETUP_CHECKLIST_PATH, location.origin).href);
  return kept !== undefined;
}

const WORKER_WAIT_MS = 10_000;

export async function keepSetupChecklistOffline(): Promise<void> {
  if (!("serviceWorker" in navigator) || !("caches" in globalThis)) {
    throw new Error("This browser can't keep the setup checklist for offline use.");
  }
  const existing = await checklistRegistration();
  if (!navigator.onLine && existing?.active) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), WORKER_WAIT_MS);
  });
  try {
    const outcome = await Promise.race([registerChecklistWorker(), timedOut]);
    if (outcome === "timeout") {
      if (await setupChecklistOfflineReady()) return;
      throw new Error(
        "The setup checklist couldn't be saved for offline use because the connection stopped responding. Check your internet connection and try again.",
      );
    }
  } finally {
    clearTimeout(timer);
  }
}

async function registerChecklistWorker(): Promise<void> {
  const registration = await navigator.serviceWorker.register(
    new URL("./setup-checklist-worker.ts", import.meta.url),
    {
      type: "module",
      scope: SETUP_CHECKLIST_PATH,
      updateViaCache: "none",
    },
  );
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (worker === null) throw new Error("The setup checklist couldn't be saved for offline use.");
  try {
    await activated(worker);
  } catch (error) {
    if (registration.active === null) throw error;
  }
  if (!(await setupChecklistOfflineReady())) {
    throw new Error("The setup checklist couldn't be saved for offline use.");
  }
}
