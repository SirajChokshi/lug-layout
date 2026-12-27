import {
  createSetupWakeLock,
  keepSetupChecklistOffline,
  listSetupChecklists,
  markSetupItems,
  readSetupChecklist,
  removeSetupChecklist,
  SETUP_CHECKLIST_PATH,
  setupChecklistError,
  setupChecklistIds,
  setupChecklistOfflineReady,
  setupChecklistUrl,
  setupTableIds,
  subscribeSetupChecklists,
  type SavedSetupChecklist,
  type WakeState,
} from "@brr/client/setup-checklist";
import type { SetupChecklist, SetupItem } from "@brr/schema/plan";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "empty" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly saved: SavedSetupChecklist };

function imageSource(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function wakeText(state: WakeState): string {
  switch (state) {
    case "off":
      return "Keep screen awake";
    case "requesting":
      return "Keeping screen awake…";
    case "on":
      return "Screen stays awake";
    case "waiting":
      return "Screen wake lock paused";
    case "unsupported":
      return "This browser can't keep the screen awake";
    case "failed":
      return "Couldn't keep the screen awake";
    default: {
      const unhandled: never = state;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function Drawing({ svg, alt }: { readonly svg: string; readonly alt: string }) {
  const [enlarged, setEnlarged] = useState(false);
  return (
    <figure className="setup-drawing" data-enlarged={enlarged}>
      <div className="setup-drawing-scroll">
        <img src={imageSource(svg)} alt={alt} />
      </div>
      <figcaption>
        <button type="button" aria-pressed={enlarged} onClick={() => setEnlarged(!enlarged)}>
          {enlarged ? "Fit drawing" : "Enlarge drawing"}
        </button>
      </figcaption>
    </figure>
  );
}

function Check({
  checked,
  label,
  detail,
  number,
  onChange,
  primary = false,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly detail?: string;
  readonly number?: number | null;
  readonly onChange: (checked: boolean) => void;
  readonly primary?: boolean;
}) {
  return (
    <label className="setup-check" data-done={checked} data-primary={primary}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {number !== undefined && number !== null && <span className="setup-number">{number}</span>}
      <span className="setup-check-text">
        <span>{label}</span>
        {detail !== undefined && <span className="setup-detail">{detail}</span>}
      </span>
    </label>
  );
}

function ItemList({
  items,
  done,
  mark,
}: {
  readonly items: ReadonlyArray<SetupItem>;
  readonly done: ReadonlySet<string>;
  readonly mark: (ids: ReadonlyArray<string>, checked: boolean) => void;
}) {
  return (
    <ul className="setup-items">
      {items.map((item) => (
        <li key={item.id}>
          <Check
            checked={done.has(item.id)}
            label={item.label}
            detail={item.detail}
            number={item.number}
            onChange={(checked) => mark([item.id], checked)}
          />
        </li>
      ))}
    </ul>
  );
}

function countDone(ids: ReadonlyArray<string>, done: ReadonlySet<string>): number {
  return ids.filter((id) => done.has(id)).length;
}

function switchChecklist(id: string): void {
  location.assign(id === "" ? SETUP_CHECKLIST_PATH : setupChecklistUrl(id));
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener("online", listener);
      window.addEventListener("offline", listener);
      return () => {
        window.removeEventListener("online", listener);
        window.removeEventListener("offline", listener);
      };
    },
    () => navigator.onLine,
  );
}

function WakeControl() {
  const [lock] = useState(createSetupWakeLock);
  const state = useSyncExternalStore(lock.subscribe, lock.state);
  useEffect(() => lock.attach(), [lock]);
  const active = state === "on" || state === "requesting" || state === "waiting";
  return (
    <div className="setup-wake">
      <button
        type="button"
        data-action="setup-wake-lock"
        data-state={state}
        aria-pressed={active}
        disabled={state === "unsupported"}
        onClick={() => lock.set(!active)}
      >
        {wakeText(state)}
      </button>
      <span role="status" className="setup-detail">
        {state === "failed"
          ? "The browser refused to keep the screen on. Tap to try again."
          : state === "waiting"
            ? "The screen will stay awake again when you return to this page."
            : ""}
      </span>
    </div>
  );
}

export function SetupChecklistPage() {
  const online = useOnline();
  const [offlineReady, setOfflineReady] = useState<boolean | null>(null);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [savedLists, setSavedLists] = useState<ReadonlyArray<SetupChecklist>>([]);
  const [selected, setSelected] = useState<string | null>(() => {
    const hash = location.hash.slice(1);
    return hash === "" ? null : decodeURIComponent(hash);
  });
  const [hideDone, setHideDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"reset" | "remove" | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const currentId = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    const refresh = async (): Promise<void> => {
      try {
        const lists = await listSetupChecklists();
        const requested =
          currentId.current ?? new URLSearchParams(location.search).get("checklist");
        const id = requested ?? lists[0]?.id ?? null;
        const saved = id === null ? null : await readSetupChecklist(id);
        if (!live) return;
        setSavedLists(lists);
        if (saved === null) {
          currentId.current = null;
          setLoad({ kind: "empty" });
        } else {
          currentId.current = saved.checklist.id;
          setLoad({ kind: "ready", saved });
        }
      } catch (failure) {
        if (live) setLoad({ kind: "error", message: setupChecklistError(failure) });
      }
    };
    void refresh();
    const unsubscribe = subscribeSetupChecklists(() => void refresh());
    const checkOffline = async (): Promise<void> => {
      try {
        if (navigator.onLine) await keepSetupChecklistOffline().catch(() => undefined);
        const ready = await setupChecklistOfflineReady();
        if (live) setOfflineReady(ready);
      } catch {
        if (live) setOfflineReady(false);
      }
    };
    void checkOffline();
    const popped = (): void => {
      const hash = location.hash.slice(1);
      setSelected(hash === "" ? null : decodeURIComponent(hash));
    };
    window.addEventListener("popstate", popped);
    return () => {
      live = false;
      unsubscribe();
      window.removeEventListener("popstate", popped);
    };
  }, []);

  const choose = (table: string | null): void => {
    setSelected(table);
    setConfirm(null);
    history.pushState(
      null,
      "",
      `${location.pathname}${location.search}${table === null ? "" : `#${encodeURIComponent(table)}`}`,
    );
    window.scrollTo(0, 0);
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  };

  const mark = (ids: ReadonlyArray<string>, checked: boolean): void => {
    const id = currentId.current;
    if (id === null || ids.length === 0) return;
    setLoad((current) => {
      if (current.kind !== "ready" || current.saved.checklist.id !== id) return current;
      const nextDone = new Set(current.saved.done);
      for (const item of ids) {
        if (checked) nextDone.add(item);
        else nextDone.delete(item);
      }
      return { kind: "ready", saved: { checklist: current.saved.checklist, done: nextDone } };
    });
    const write = queue.current.then(async () => {
      try {
        const saved = await markSetupItems(id, ids, checked);
        if (currentId.current === id && queue.current === write) setLoad({ kind: "ready", saved });
        setError(null);
      } catch (failure) {
        setError(`Your change wasn't saved. ${setupChecklistError(failure)}`);
        const saved = await readSetupChecklist(id).catch(() => null);
        if (currentId.current !== id) return;
        if (saved !== null) {
          setLoad({ kind: "ready", saved });
        } else {
          setLoad((current) => {
            if (current.kind !== "ready" || current.saved.checklist.id !== id) return current;
            const nextDone = new Set(current.saved.done);
            for (const item of ids) {
              if (checked) nextDone.delete(item);
              else nextDone.add(item);
            }
            return { kind: "ready", saved: { checklist: current.saved.checklist, done: nextDone } };
          });
        }
      }
    });
    queue.current = write;
  };

  const remove = async (): Promise<void> => {
    const id = currentId.current;
    if (id === null) return;
    try {
      await queue.current;
      await removeSetupChecklist(id);
      location.assign(SETUP_CHECKLIST_PATH);
    } catch (failure) {
      setError(setupChecklistError(failure));
    }
  };

  const saved = load.kind === "ready" ? load.saved : null;
  const checklist = saved?.checklist ?? null;
  const done = saved?.done ?? new Set<string>();
  const all = checklist === null ? [] : setupChecklistIds(checklist);
  const completed = countDone(all, done);
  const tableIndex = checklist?.tables.findIndex((table) => table.id === selected) ?? -1;
  const table = tableIndex < 0 ? undefined : checklist?.tables[tableIndex];
  const previous = tableIndex > 0 ? checklist?.tables[tableIndex - 1] : undefined;
  const next = tableIndex >= 0 ? checklist?.tables[tableIndex + 1] : undefined;
  const tableIds = table === undefined ? [] : setupTableIds(table);
  const tableDone = countDone(tableIds, done);
  const tablesComplete =
    checklist?.tables.filter((each) => {
      const ids = setupTableIds(each);
      return countDone(ids, done) === ids.length;
    }).length ?? 0;

  return (
    <div className="setup-page">
      <header className="setup-header">
        <div className="setup-header-row">
          <a href="/" className="setup-back">
            Back to editor
          </a>
          <span className="setup-offline" data-offline-ready={offlineReady === true}>
            {offlineReady === true
              ? online
                ? "Available offline"
                : "Offline · saved on this device"
              : offlineReady === false
                ? "Offline access unavailable"
                : "Checking offline access…"}
          </span>
        </div>
        <WakeControl />
      </header>
      <main className="setup-main">
        {load.kind === "loading" && <p role="status">Loading setup checklist…</p>}
        {load.kind === "error" && (
          <p className="setup-error" role="alert">
            {load.message}
          </p>
        )}
        {load.kind === "empty" && (
          <section>
            <h1>Setup checklist</h1>
            <p>
              No setup checklist is saved here. Open a plan in the editor and choose Setup
              checklist.
            </p>
            {savedLists.length > 0 && (
              <a href={SETUP_CHECKLIST_PATH}>Show saved setup checklists</a>
            )}
          </section>
        )}
        {checklist !== null && (
          <>
            <div className="setup-title">
              <p className="setup-detail">
                {checklist.worldName}
                {checklist.planName === checklist.worldName ? "" : ` · ${checklist.planName}`}
              </p>
              <h1 ref={heading} tabIndex={-1}>
                {table === undefined ? "Setup checklist" : table.title}
              </h1>
              {table === undefined &&
                checklist.event.map((line, index) => (
                  <p className="setup-detail" key={`${index}:${line}`}>
                    {line}
                  </p>
                ))}
            </div>
            {savedLists.length > 1 && table === undefined && (
              <label className="setup-select">
                Saved checklists
                <select
                  value={checklist.id}
                  onChange={(event) => switchChecklist(event.target.value)}
                >
                  {savedLists.map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.worldName} · {list.planName}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="setup-progress">
              <p role="status">
                {table === undefined
                  ? `${tablesComplete} of ${checklist.tables.length} tables complete · ${completed} of ${all.length} steps done`
                  : `${tableDone} of ${tableIds.length} steps done on this table`}
              </p>
              <progress
                aria-label={table === undefined ? "Setup progress" : `${table.title} progress`}
                max={Math.max(1, table === undefined ? all.length : tableIds.length)}
                value={table === undefined ? completed : tableDone}
              />
            </div>
            {error !== null && (
              <p className="setup-error" role="alert">
                {error}
              </p>
            )}
            {table === undefined ? (
              <>
                {checklist.warnings.length > 0 && (
                  <ul className="setup-warning">
                    {checklist.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
                <ul className="setup-tables">
                  {checklist.tables.map((each) => {
                    const ids = setupTableIds(each);
                    const count = countDone(ids, done);
                    return (
                      <li key={each.id}>
                        <button
                          type="button"
                          data-setup-table={each.id}
                          data-complete={count === ids.length}
                          onClick={() => choose(each.id)}
                        >
                          <span>
                            <strong>{each.title}</strong>
                            <span className="setup-detail">{each.details}</span>
                          </span>
                          <span className="setup-table-count">
                            {count === ids.length ? "Complete" : `${count} / ${ids.length}`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {checklist.extras.length > 0 && (
                  <section>
                    <h2>Not on a table</h2>
                    <ItemList items={checklist.extras} done={done} mark={mark} />
                  </section>
                )}
                {checklist.overview !== null && (
                  <details className="setup-section">
                    <summary>Whole plan</summary>
                    <Drawing svg={checklist.overview} alt={`Plan of ${checklist.planName}`} />
                  </details>
                )}
                <section className="setup-manage">
                  <p className="setup-detail">
                    Saved on this device {new Date(checklist.savedAt).toLocaleString()}. To update
                    it after changing the layout, open Setup checklist from the plan again.
                    Unchanged steps keep their progress.
                  </p>
                  {confirm === null ? (
                    <div className="setup-buttons">
                      <button
                        type="button"
                        disabled={completed === 0}
                        onClick={() => setConfirm("reset")}
                      >
                        Reset checklist
                      </button>
                      <button type="button" onClick={() => setConfirm("remove")}>
                        Remove saved checklist
                      </button>
                    </div>
                  ) : (
                    <div className="setup-confirm" role="group" aria-label="Confirm change">
                      <p>
                        {confirm === "reset"
                          ? "Clear all progress and start this setup again?"
                          : "Remove this checklist and its progress from this device?"}
                      </p>
                      <div className="setup-buttons">
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm === "reset") {
                              mark(all, false);
                              setConfirm(null);
                            } else void remove();
                          }}
                        >
                          {confirm === "reset" ? "Clear all progress" : "Remove checklist"}
                        </button>
                        <button type="button" onClick={() => setConfirm(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </>
            ) : (
              <>
                <button type="button" className="setup-all" onClick={() => choose(null)}>
                  All tables
                </button>
                <p>{table.details}</p>
                {table.drawing !== null && (
                  <Drawing
                    key={table.id}
                    svg={table.drawing}
                    alt={`Setup sheet for ${table.title}`}
                  />
                )}
                <Check
                  primary
                  checked={done.has(table.setupId)}
                  label="Table is set up"
                  onChange={(checked) => mark([table.setupId], checked)}
                />
                <div className="setup-content-heading">
                  <h2>On this table</h2>
                  <button
                    type="button"
                    data-action="setup-whole-table"
                    onClick={() => mark(tableIds, tableDone !== tableIds.length)}
                  >
                    {tableDone === tableIds.length
                      ? "Clear this table"
                      : "Mark whole table as set up"}
                  </button>
                </div>
                {table.items.length > 0 && (
                  <label className="setup-filter">
                    <input
                      type="checkbox"
                      checked={hideDone}
                      onChange={(event) => setHideDone(event.target.checked)}
                    />
                    Hide completed items
                  </label>
                )}
                {table.items.length === 0 ? (
                  <p className="setup-detail">Nothing is placed on this table.</p>
                ) : (
                  <ItemList
                    items={
                      hideDone ? table.items.filter((item) => !done.has(item.id)) : table.items
                    }
                    done={done}
                    mark={mark}
                  />
                )}
                {table.notes.length > 0 && (
                  <details className="setup-section">
                    <summary>Notes on this table ({table.notes.length})</summary>
                    <ul>
                      {table.notes.map((note, index) => (
                        <li key={`${index}:${note}`}>{note}</li>
                      ))}
                    </ul>
                  </details>
                )}
                {table.problems.length > 0 && (
                  <details className="setup-section">
                    <summary>Issues on this table ({table.problems.length})</summary>
                    <ul>
                      {table.problems.map((problem, index) => (
                        <li key={`${index}:${problem}`}>{problem}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <nav className="setup-navigation" aria-label="Tables">
                  <button
                    type="button"
                    disabled={previous === undefined}
                    onClick={() => previous && choose(previous.id)}
                  >
                    Previous table
                  </button>
                  {next !== undefined ? (
                    <button type="button" onClick={() => choose(next.id)}>
                      Next table
                    </button>
                  ) : (
                    <button type="button" onClick={() => choose(null)}>
                      All tables
                    </button>
                  )}
                </nav>
              </>
            )}
            <div className="setup-disclaimer">{checklist.disclaimer}</div>
          </>
        )}
      </main>
    </div>
  );
}
