import {
  decodeSetupChecklist as decodeChecklist,
  decodeSetupProgress as decodeProgress,
  type SetupChecklist,
  type SetupTable,
} from "@brr/schema/plan";

const DATABASE = "brr-setup-checklists";
const CHECKLISTS = "checklists";
const PROGRESS = "progress";
const CHANNEL = "brr.setup-checklists";

export const SETUP_CHECKLIST_PATH = "/setup-checklist/";

export interface SavedSetupChecklist {
  readonly checklist: SetupChecklist;
  readonly done: ReadonlySet<string>;
}

export function setupChecklistId(worldId: string, planName: string): string {
  return JSON.stringify([worldId, planName]);
}

export function findSetupChecklist(
  lists: ReadonlyArray<SetupChecklist>,
  worldId: string,
  plan: { readonly id: string; readonly name: string },
  plans: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): SetupChecklist | null {
  const own = lists.filter((list) => list.worldId === worldId);
  const named = own.find((list) => list.planName === plan.name);
  if (named) return named;
  const names = new Set(plans.map((each) => each.name));
  return own.find((list) => list.planId === plan.id && !names.has(list.planName)) ?? null;
}

export function setupChecklistUrl(id: string): string {
  return `${SETUP_CHECKLIST_PATH}?${new URLSearchParams({ checklist: id }).toString()}`;
}

export function setupChecklistError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === "QuotaExceededError") {
    return "This browser's storage for the site is full. Free some space and try again.";
  }
  if (error.name === "SecurityError") {
    return "This browser isn't allowing the site to save data. Allow site data for this site and try again.";
  }
  if (
    error.message.includes("Connection to Indexed Database server lost") ||
    error.name === "InvalidStateError"
  ) {
    return "This browser lost its connection to the site's storage. Try again, or reload the page if the problem continues.";
  }
  return error.message;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const opening = indexedDB.open(DATABASE, 1);
  opening.addEventListener("upgradeneeded", () => {
    opening.result.createObjectStore(CHECKLISTS, { keyPath: "id" });
    opening.result.createObjectStore(PROGRESS);
  });
  const db = await result(opening);
  try {
    const tx =
      mode === "readwrite"
        ? db.transaction([CHECKLISTS, PROGRESS], mode, { durability: "strict" })
        : db.transaction([CHECKLISTS, PROGRESS], mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.addEventListener("complete", () => resolve());
      tx.addEventListener("abort", () =>
        reject(tx.error ?? new Error("This browser didn't save the setup checklist.")),
      );
    });
    committed.catch(() => undefined);
    try {
      const value = await run(tx);
      await committed;
      return value;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        await committed.catch(() => undefined);
      }
      throw error;
    }
  } finally {
    db.close();
  }
}

export function setupTableIds(table: SetupTable): ReadonlyArray<string> {
  return [table.setupId, ...table.items.map((item) => item.id)];
}

export function setupChecklistIds(checklist: SetupChecklist): ReadonlyArray<string> {
  return [...checklist.tables.flatMap(setupTableIds), ...checklist.extras.map((item) => item.id)];
}

function announce(id: string): void {
  try {
    localStorage.setItem(CHANNEL, JSON.stringify([id, Date.now(), Math.random()]));
  } catch {
    return;
  }
}

export function subscribeSetupChecklists(listener: () => void): () => void {
  const changed = (event: StorageEvent): void => {
    if (event.key === CHANNEL) listener();
  };
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
}

export async function readSetupChecklist(id: string): Promise<SavedSetupChecklist | null> {
  return transaction("readonly", async (tx) => {
    const [checklist, progress] = await Promise.all([
      result<unknown>(tx.objectStore(CHECKLISTS).get(id)),
      result<unknown>(tx.objectStore(PROGRESS).get(id)),
    ]);
    return checklist === undefined
      ? null
      : { checklist: decodeChecklist(checklist), done: decodeProgress(progress) };
  });
}

export async function listSetupChecklists(): Promise<ReadonlyArray<SetupChecklist>> {
  return transaction("readonly", async (tx) => {
    const all: unknown[] = await result(tx.objectStore(CHECKLISTS).getAll());
    return all.map(decodeChecklist).toSorted((a, b) => b.savedAt - a.savedAt);
  });
}

export async function saveSetupChecklist(
  checklist: SetupChecklist,
  previousId: string = checklist.id,
): Promise<void> {
  await transaction("readwrite", async (tx) => {
    const progress = tx.objectStore(PROGRESS);
    const checklists = tx.objectStore(CHECKLISTS);
    const previous = decodeProgress(await result<unknown>(progress.get(previousId)));
    const kept = setupChecklistIds(checklist).filter((id) => previous.has(id));
    if (previousId !== checklist.id) {
      checklists.delete(previousId);
      progress.delete(previousId);
    }
    checklists.put(checklist);
    progress.put(kept, checklist.id);
  });
  announce(checklist.id);
}

export async function markSetupItems(
  id: string,
  items: ReadonlyArray<string>,
  done: boolean,
): Promise<SavedSetupChecklist> {
  const saved = await transaction("readwrite", async (tx) => {
    const progress = tx.objectStore(PROGRESS);
    const [rawChecklist, rawProgress] = await Promise.all([
      result<unknown>(tx.objectStore(CHECKLISTS).get(id)),
      result<unknown>(progress.get(id)),
    ]);
    if (rawChecklist === undefined) throw new Error("This setup checklist was removed.");
    const checklist = decodeChecklist(rawChecklist);
    const current = decodeProgress(rawProgress);
    const valid = new Set(setupChecklistIds(checklist));
    for (const item of items) {
      if (done && valid.has(item)) current.add(item);
      else if (!done) current.delete(item);
    }
    progress.put([...current], id);
    return { checklist, done: current };
  });
  announce(id);
  return saved;
}

export async function removeSetupChecklist(id: string): Promise<void> {
  await transaction("readwrite", async (tx) => {
    tx.objectStore(CHECKLISTS).delete(id);
    tx.objectStore(PROGRESS).delete(id);
  });
  announce(id);
}

export type WakeState = "off" | "requesting" | "on" | "waiting" | "unsupported" | "failed";

export interface SetupWakeLock {
  state(): WakeState;
  subscribe(listener: () => void): () => void;
  set(enabled: boolean): void;
  attach(): () => void;
}

export function createSetupWakeLock(): SetupWakeLock {
  const supported = "wakeLock" in navigator && navigator.wakeLock !== undefined;
  let enabled = false;
  let state: WakeState = supported ? "off" : "unsupported";
  let sentinel: WakeLockSentinel | null = null;
  let pending = false;
  const listeners = new Set<() => void>();

  const show = (next: WakeState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  const acquire = async (): Promise<void> => {
    if (!enabled || !supported || pending || sentinel !== null) return;
    if (document.visibilityState !== "visible") {
      show("waiting");
      return;
    }
    pending = true;
    show("requesting");
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (!enabled) {
        await lock.release();
        return;
      }
      if (lock.released) {
        show("waiting");
        return;
      }
      sentinel = lock;
      lock.addEventListener("release", () => {
        if (sentinel !== lock) return;
        sentinel = null;
        show(enabled ? "waiting" : "off");
      });
      show("on");
    } catch {
      if (enabled) show(document.visibilityState === "visible" ? "failed" : "waiting");
    } finally {
      pending = false;
    }
  };

  const visibility = (): void => {
    if (document.visibilityState === "visible") void acquire();
  };
  return {
    attach() {
      document.addEventListener("visibilitychange", visibility);
      return () => {
        enabled = false;
        document.removeEventListener("visibilitychange", visibility);
        const lock = sentinel;
        sentinel = null;
        if (lock) void lock.release().catch(() => undefined);
        if (supported) show("off");
      };
    },
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      if (!supported) return;
      enabled = next;
      if (next) {
        void acquire();
        return;
      }
      const lock = sentinel;
      sentinel = null;
      if (lock) void lock.release().catch(() => undefined);
      show("off");
    },
  };
}
