import {
  commandEnabled,
  groupLayoutObjects,
  isLayoutPending,
  layoutTables,
  objectCount,
  STUD_LDU,
  tallyText,
  type IEditor,
  type IEditorCamera,
  type ILayerService,
  type IOutcomes,
  type IPlanService,
  type LayoutGrouping,
  type LayoutObject,
  type LayoutObjectGroup,
} from "@brr/client";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { InspectorSection } from "./inspector-section.tsx";
import { announceOutcomesElsewhere } from "./outcome-line.tsx";
import { useChromeSnapshot } from "./use-editor.ts";

const PAGE_SIZE = 50;

const MOVES = [
  { label: "X −1", name: "Move one stud toward decreasing X", dx: -1, dz: 0 },
  { label: "X +1", name: "Move one stud toward increasing X", dx: 1, dz: 0 },
  { label: "Z −1", name: "Move one stud toward decreasing Z", dx: 0, dz: -1 },
  { label: "Z +1", name: "Move one stud toward increasing Z", dx: 0, dz: 1 },
] as const;

interface LayoutObjectsPanelProps {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly plans: IPlanService;
  readonly layers: ILayerService;
  readonly outcomes: IOutcomes;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly revealed: number;
}

type Announce = (text: string) => void;

function describe(object: LayoutObject): string {
  return [object.location, object.tableName, object.group === null ? "" : `Group ${object.group}`]
    .filter((part) => part !== "")
    .join(", ");
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

function centreDistance(a: LayoutObject, b: LayoutObject): number {
  return (
    Math.abs(a.box.minX + a.box.maxX - b.box.minX - b.box.maxX) +
    Math.abs(a.box.minZ + a.box.maxZ - b.box.minZ - b.box.maxZ)
  );
}

function followObject(
  previous: LayoutObject | undefined,
  objects: ReadonlyArray<LayoutObject>,
): LayoutObject | undefined {
  if (previous === undefined) return objects.find((object) => object.selected);
  const same = objects.find((object) => object.id === previous.id);
  if (previous.kind !== "track") return same;
  const candidates = objects.filter(
    (object) => object.selected && object.kind === "track" && object.name === previous.name,
  );
  if (candidates.length === 0) return same?.selected ? same : undefined;
  return candidates.reduce((best, object) =>
    centreDistance(object, previous) < centreDistance(best, previous) ? object : best,
  );
}

type FocusTarget =
  | { readonly kind: "edit" }
  | { readonly kind: "undo" }
  | { readonly kind: "restored"; readonly id: string | null }
  | { readonly kind: "object"; readonly id: string | null };

interface FocusRequest {
  readonly target: FocusTarget;
}

interface EditRecord {
  readonly action: "move" | "turn" | "rename" | "delete" | "undo";
  readonly object: LayoutObject | undefined;
  readonly name: string;
  readonly serial: number;
  readonly before: string;
  readonly depth: number;
}

function stateText(editor: IEditor): string {
  const snapshot = editor.snapshot();
  const selection = snapshot.selection;
  return JSON.stringify([
    snapshot.placements,
    snapshot.history,
    selection?.box ?? null,
    selection?.labels ?? null,
    selection?.primary ?? null,
  ]);
}

export function LayoutObjectsPanel(props: LayoutObjectsPanelProps) {
  const panel = useRef<HTMLDetailsElement>(null);
  const { revealed } = props;
  useEffect(() => {
    if (revealed === 0) return;
    const element = panel.current;
    element?.scrollIntoView({ block: "nearest" });
    const target =
      element?.querySelector<HTMLElement>("[data-layout-filter]") ??
      element?.querySelector<HTMLElement>("summary");
    target?.focus();
  }, [revealed]);
  return (
    <InspectorSection
      ref={panel}
      title="Placed objects"
      className="layout-objects-panel"
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      {props.open && <LayoutObjects {...props} />}
    </InspectorSection>
  );
}

function layoutStore(editor: IEditor, plans: IPlanService, layers: ILayerService) {
  let cached: {
    readonly objects: ReadonlyArray<LayoutObject>;
    readonly planVersion: number;
    readonly tables: ReturnType<typeof layoutTables>;
  } | null = null;
  return {
    subscribe(listener: () => void): () => void {
      const stops = [
        editor.subscribe(listener),
        plans.subscribe(listener),
        layers.subscribe(listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    read() {
      const objects = editor.layoutObjects();
      const planVersion = plans.version();
      if (cached !== null && cached.objects === objects && cached.planVersion === planVersion) {
        return cached;
      }
      const tables =
        cached !== null && cached.planVersion === planVersion ? cached.tables : layoutTables(plans);
      cached = { objects, planVersion, tables };
      return cached;
    },
  };
}

function navigateObjects(event: KeyboardEvent<HTMLDivElement>): void {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const row = target.closest<HTMLElement>("[data-layout-object]");
  if (row === null) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-layout-object]")];
  const at = rows.indexOf(row);
  const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")];
  const column = buttons.indexOf(target as HTMLButtonElement);
  let next: HTMLElement | undefined;
  switch (event.key) {
    case "ArrowDown":
    case "ArrowUp": {
      const nextRow = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      next = nextRow?.querySelectorAll<HTMLButtonElement>("button")[Math.max(column, 0)];
      break;
    }
    case "ArrowRight":
      next = buttons[column + 1];
      break;
    case "ArrowLeft":
      next = buttons[column - 1];
      break;
    case "Home":
      next = rows[0]?.querySelector<HTMLButtonElement>("button") ?? undefined;
      break;
    case "End":
      next = rows.at(-1)?.querySelector<HTMLButtonElement>("button") ?? undefined;
      break;
    default:
      return;
  }
  event.preventDefault();
  next?.focus();
}

function LayoutObjects({ editor, camera, plans, layers, outcomes }: LayoutObjectsPanelProps) {
  const snapshot = useChromeSnapshot(editor);
  const [store] = useState(() => layoutStore(editor, plans, layers));
  const { objects, tables } = useSyncExternalStore(store.subscribe, store.read);
  const [chosenGrouping, setChosenGrouping] = useState<LayoutGrouping | null>(null);
  const grouping = chosenGrouping ?? (tables.length > 0 ? "table" : "type");
  const [query, setQuery] = useState("");
  const groups = useMemo(
    () => groupLayoutObjects(objects, tables, grouping, query),
    [objects, tables, grouping, query],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [limits, setLimits] = useState<ReadonlyMap<string, number>>(new Map());
  const [active, setActive] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState({ text: "", serial: 0 });
  const root = useRef<HTMLDivElement>(null);
  const editHeading = useRef<HTMLHeadingElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const pending = useRef<{ record: EditRecord; stop: () => void } | null>(null);
  const current = useRef<LayoutObject | undefined>(undefined);
  const editedObjects = useRef<Array<{ readonly depth: number; readonly object: LayoutObject }>>(
    [],
  );
  const id = useId();

  const announce: Announce = (text) =>
    setAnnouncement((previous) => ({ text, serial: previous.serial + 1 }));

  const requestFocus = (request: FocusTarget): void => setFocusRequest({ target: request });

  useEffect(() => {
    if (focusRequest === null) return;
    const request = focusRequest.target;
    if (request.kind === "edit") {
      editHeading.current?.focus();
      return;
    }
    if (request.kind === "undo") {
      undoButton.current?.focus();
      return;
    }
    const rows = [...(root.current?.querySelectorAll<HTMLElement>("[data-layout-object]") ?? [])];
    if (request.kind === "restored") {
      const restored = rows.find((element) => element.dataset["layoutObject"] === request.id);
      const button = restored?.querySelector<HTMLElement>("button");
      (button ?? undoButton.current ?? filter.current)?.focus();
      return;
    }
    const row = rows.find((element) => element.dataset["layoutObject"] === request.id) ?? rows[0];
    const button = row?.querySelector<HTMLElement>("button");
    (button ?? filter.current)?.focus();
  }, [focusRequest]);

  useEffect(
    () => () => {
      pending.current?.stop();
      pending.current = null;
    },
    [],
  );

  const groupKey = (group: LayoutObjectGroup): string => `${grouping}:${group.id}`;
  const visible = groups.flatMap((group) => {
    const key = groupKey(group);
    return collapsed.has(key) ? [] : group.objects.slice(0, limits.get(key) ?? PAGE_SIZE);
  });
  const tabStop = visible.some((object) => object.id === active)
    ? active
    : (visible[0]?.id ?? null);

  const choose = (object: LayoutObject): boolean => {
    const refusal = editor.selectLayoutObject(object.id);
    if (refusal !== null) {
      announce(sentence(`Couldn't select ${object.name}: ${refusal}`));
      return false;
    }
    current.current = object;
    setEditingId(object.id);
    setActive(object.id);
    return true;
  };

  const selectionNote = (): string => {
    const selection = editor.snapshot().selection;
    if (selection === null || selection.members.length <= 1) return "";
    return ` The whole selection is ${tallyText(selection.tally)}.`;
  };

  const select = (object: LayoutObject): void => {
    if (!choose(object)) return;
    announce(sentence(`Selected ${object.name}, ${describe(object)}`) + selectionNote());
  };

  const frame = (object: LayoutObject): void => {
    camera.focus(object.box);
    announce(sentence(`Framed ${object.name}, ${describe(object)}`));
  };

  const edit = (object: LayoutObject): void => {
    if (!choose(object)) return;
    setEditing(true);
    requestFocus({ kind: "edit" });
    const now = editor.snapshot();
    announce(
      sentence(
        now.readOnly
          ? `Selected ${object.name}. This world is read-only`
          : `Editing ${object.name}, ${describe(object)}`,
      ) + selectionNote(),
    );
  };

  const revealObject = (idToFocus: string | null, after: ReadonlyArray<LayoutObject>): void => {
    if (idToFocus === null) return;
    for (const group of groupLayoutObjects(after, tables, grouping, query)) {
      const index = group.objects.findIndex((candidate) => candidate.id === idToFocus);
      if (index < 0) continue;
      const key = groupKey(group);
      setCollapsed((previous) => {
        if (!previous.has(key)) return previous;
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
      if (index >= (limits.get(key) ?? PAGE_SIZE)) {
        setLimits((previous) => new Map(previous).set(key, index + 1));
      }
    }
  };

  const focusAfterUndo = (target: LayoutObject | undefined, after: ReadonlyArray<LayoutObject>) => {
    const focused = document.activeElement;
    if (
      focused !== null &&
      focused !== document.body &&
      root.current !== null &&
      !root.current.contains(focused)
    ) {
      return;
    }
    revealObject(target?.id ?? null, after);
    requestFocus({ kind: "restored", id: target?.id ?? null });
  };

  const finish = (record: EditRecord): void => {
    announceOutcomesElsewhere(outcomes, record.serial);
    const latest = outcomes.latest();
    const outcome = latest !== null && latest.serial > record.serial ? latest : null;
    const now = editor.snapshot();
    const after = editor.layoutObjects();
    let followed = record.action === "delete" ? undefined : followObject(record.object, after);
    if (record.action === "undo" && followed === undefined) {
      const previous = record.object;
      followed =
        (previous === undefined
          ? undefined
          : after.find((object) => object.id === previous.id && object.name === previous.name)) ??
        after.find((object) => object.selected);
    }
    if (followed !== undefined) {
      current.current = followed;
      setEditingId(followed.id);
      setActive(followed.id);
    }
    const outcomeText =
      outcome === null
        ? ""
        : [outcome.text.headline, outcome.text.detail ?? ""].filter(Boolean).join(" ");
    const refusal = now.selectionRefusal;
    if (
      outcome?.outcome.status === "refused" ||
      outcome?.outcome.status === "no-change" ||
      (refusal !== null && stateText(editor) === record.before)
    ) {
      announce(sentence(outcomeText || refusal || `${record.name} didn't change`));
      if (record.action === "undo") focusAfterUndo(followed, after);
      return;
    }
    const depth = now.history.undoDepth;
    if (record.action === "undo") {
      editedObjects.current = editedObjects.current.filter((entry) => entry.depth <= depth);
    } else if (depth > record.depth && record.object !== undefined) {
      editedObjects.current = [
        ...editedObjects.current.filter((entry) => entry.depth <= record.depth),
        { depth, object: followed ?? record.object },
      ];
    }
    switch (record.action) {
      case "delete": {
        if (now.selection === null && stateText(editor) !== record.before) {
          setEditing(false);
          current.current = undefined;
          announce(`Deleted ${record.name}. Undo restores it.`);
          requestFocus({ kind: "undo" });
        } else {
          announce(sentence(outcomeText || `${record.name} wasn't deleted`));
        }
        return;
      }
      case "undo":
        setEditing(now.selection !== null && editing);
        focusAfterUndo(followed, after);
        announce(
          sentence(
            outcomeText ||
              (followed === undefined
                ? "Undid the last edit"
                : `Undid the last edit. ${followed.name}, ${describe(followed)}`),
          ),
        );
        return;
      case "move":
      case "turn":
      case "rename": {
        if (stateText(editor) === record.before) {
          announce(sentence(outcomeText || `${record.name} didn't change`));
          return;
        }
        const target = followed ?? after.find((object) => object.selected);
        if (target === undefined) {
          announce(sentence(outcomeText || `Changed ${record.name}`));
          return;
        }
        if (record.action === "rename") {
          announce(`Renamed ${record.name} to ${target.name}.`);
        } else if (record.action === "move") {
          announce(sentence(`Moved ${target.name} to ${describe(target)}`));
        } else {
          announce(sentence(`Turned ${target.name}, ${describe(target)}`));
        }
        return;
      }
      default: {
        const unhandled: never = record.action;
        throw new Error(`unhandled edit ${String(unhandled)}`);
      }
    }
  };

  const finishRef = useRef(finish);
  useEffect(() => {
    finishRef.current = finish;
  });

  const runEdit = (action: EditRecord["action"], perform: () => void): void => {
    pending.current?.stop();
    pending.current = null;
    const now = editor.snapshot();
    if (editor.layoutEditPending) {
      announce("Wait for the previous edit to finish, then try again.");
      return;
    }
    if (action !== "undo") {
      const object = current.current;
      const fresh = editor.layoutObjects();
      const target = fresh.find((candidate) => candidate.id === object?.id);
      if (target === undefined || !target.selected) {
        announce("The selection changed. Choose an object from the list and edit it again.");
        setEditing(false);
        return;
      }
      if (now.mode !== "select") {
        const refusal = editor.selectLayoutObject(target.id);
        if (refusal !== null) {
          announce(sentence(refusal));
          return;
        }
      }
    }
    editor.dismissSelectionNotes();
    const selection = editor.snapshot().selection;
    const remembered =
      action === "undo"
        ? editedObjects.current.find((entry) => entry.depth === now.history.undoDepth)?.object
        : undefined;
    const object = remembered ?? current.current;
    const name =
      selection === null
        ? (object?.name ?? "object")
        : selection.members.length === 1
          ? (object?.name ?? selection.primary.label)
          : selection.groups.length === 1 && selection.loose === 0
            ? (selection.groups[0] ?? tallyText(selection.tally))
            : tallyText(selection.tally);
    const record: EditRecord = {
      action,
      object,
      name,
      serial: outcomes.latest()?.serial ?? 0,
      before: stateText(editor),
      depth: now.history.undoDepth,
    };
    const stopClaiming = outcomes.subscribe(() =>
      announceOutcomesElsewhere(outcomes, record.serial),
    );
    try {
      perform();
    } catch (error) {
      if (!isLayoutPending(error) || !editor.layoutEditPending) {
        stopClaiming();
        throw error;
      }
    }
    const wait = (): void => {
      const check = (): void => {
        if (editor.layoutEditPending || pending.current === null) return;
        pending.current.stop();
        pending.current = null;
        try {
          finishRef.current(record);
        } catch (error) {
          if (!isLayoutPending(error)) throw error;
          editor.waitForLayoutObjects();
          wait();
        }
      };
      const stopEditor = editor.subscribe(check);
      const stopOutcomes = outcomes.subscribe(check);
      const stopQueued = editor.onQueuedEdits?.(() => queueMicrotask(check));
      pending.current = {
        record,
        stop: () => {
          stopEditor();
          stopOutcomes();
          stopQueued?.();
          stopClaiming();
        },
      };
    };
    if (!editor.layoutEditPending) {
      try {
        finish(record);
        stopClaiming();
        return;
      } catch (error) {
        if (!isLayoutPending(error)) {
          stopClaiming();
          throw error;
        }
        editor.waitForLayoutObjects();
      }
    }
    announce(`Checking the change to ${record.name}.`);
    wait();
  };

  const backToList = (): void => {
    const idToFocus = current.current?.id ?? null;
    revealObject(idToFocus, editor.layoutObjects());
    setEditing(false);
    requestFocus({ kind: "object", id: idToFocus });
  };

  const selection = snapshot.selection;
  const editingObject = objects.find((object) => object.id === editingId);
  const editable =
    !snapshot.readOnly &&
    snapshot.status === "ready" &&
    snapshot.opening === null &&
    snapshot.gesture === null;
  const movable =
    editable && selection !== null && selection.movable && selection.primary.kind !== "child";
  const isTrain = selection?.primary.kind === "train";
  const shownCount = groups.reduce((count, group) => count + group.objects.length, 0);

  return (
    <div
      ref={root}
      className="layout-objects"
      onKeyDown={(event) => {
        if (event.key === "Escape" && editing) {
          event.preventDefault();
          backToList();
        }
        if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
      }}
    >
      <div className="layout-objects-controls">
        <label className="selection-field">
          <span className="selection-field-label">Group by</span>
          <select
            value={grouping}
            onChange={(event) => {
              const next = event.currentTarget.value === "table" ? "table" : "type";
              setChosenGrouping(next);
              announce(`Grouped by ${next}. ${objectCount(shownCount)}.`);
            }}
          >
            <option value="table">Table</option>
            <option value="type">Type</option>
          </select>
        </label>
        <label className="selection-field">
          <span className="selection-field-label">Filter objects</span>
          <input
            ref={filter}
            data-layout-filter
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setLimits(new Map());
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                announce(`${objectCount(shownCount)} found.`);
                requestFocus({ kind: "object", id: visible[0]?.id ?? null });
              }
            }}
          />
        </label>
      </div>
      <p className="layout-objects-status" role="status" aria-live="polite" aria-atomic="true">
        <span key={announcement.serial}>{announcement.text}</span>
      </p>
      {editing && selection !== null && editingObject?.selected === true && (
        <section className="layout-objects-edit" aria-labelledby={`${id}-edit`}>
          <h3 id={`${id}-edit`} ref={editHeading} tabIndex={-1}>
            Edit{" "}
            {selection.groups.length === 1 && selection.loose === 0
              ? selection.groups[0]
              : selection.members.length === 1
                ? (editingObject?.name ?? selection.primary.label)
                : tallyText(selection.tally)}
          </h3>
          {editingObject !== undefined && (
            <p className="layout-objects-meta">{describe(editingObject)}</p>
          )}
          {selection.members.length > 1 && (
            <p className="layout-objects-meta">
              Changes apply to all selected objects: {tallyText(selection.tally)}.
            </p>
          )}
          {selection.labels !== null && selection.labels.target !== "models" && (
            <RenameForm
              key={editingObject.id}
              initial={selection.labels.name ?? ""}
              placeholder={selection.labels.unnamed}
              label={selection.labels.target === "group" ? "Group name" : "Name"}
              maxLength={editor.worldNameMaxLength}
              disabled={!editable}
              onSave={(name, time) =>
                runEdit("rename", () => editor.labelSelection({ name }, time))
              }
            />
          )}
          {isTrain && selection.primary.kind === "train" && selection.primary.renamable && (
            <RenameForm
              key={`train-${editingObject.id}`}
              initial={selection.primary.named ? selection.primary.label : ""}
              placeholder={selection.primary.label}
              label="Train name"
              maxLength={editor.worldNameMaxLength}
              disabled={!editable}
              onSave={(name, time) =>
                runEdit("rename", () => editor.renameSelectedTrain(name, time))
              }
            />
          )}
          {!isTrain && (
            <div className="layout-objects-buttons" role="group" aria-label="Move by one stud">
              {MOVES.map((move) => (
                <button
                  key={move.label}
                  type="button"
                  aria-label={`${move.label}, ${move.name.toLowerCase()}`}
                  disabled={!movable}
                  onClick={(event) =>
                    runEdit("move", () =>
                      editor.moveSelectionBy(
                        move.dx * STUD_LDU,
                        move.dz * STUD_LDU,
                        event.timeStamp,
                      ),
                    )
                  }
                >
                  {move.label}
                </button>
              ))}
            </div>
          )}
          <div className="layout-objects-buttons">
            {!isTrain && (
              <button
                type="button"
                disabled={!movable}
                onClick={(event) => runEdit("turn", () => editor.rotate(event.timeStamp, -1))}
              >
                Turn back
              </button>
            )}
            <button
              type="button"
              disabled={!editable || (!movable && !isTrain)}
              onClick={(event) => runEdit("turn", () => editor.rotate(event.timeStamp, 1))}
            >
              {isTrain ? "Turn round" : "Turn"}
            </button>
            <button
              type="button"
              disabled={!editable || !commandEnabled("delete", snapshot)}
              onClick={(event) => runEdit("delete", () => editor.deleteSelection(event.timeStamp))}
            >
              Delete
            </button>
          </div>
          <div className="layout-objects-buttons">
            <button
              type="button"
              onClick={() => {
                camera.focus(selection.box);
                announce(
                  sentence(
                    editingObject === undefined
                      ? `Framed ${tallyText(selection.tally)}`
                      : `Framed ${editingObject.name}, ${describe(editingObject)}`,
                  ),
                );
              }}
            >
              Frame
            </button>
            <button type="button" onClick={backToList}>
              Back to list
            </button>
          </div>
        </section>
      )}
      {(editing || announcement.serial > 0) && (
        <div className="layout-objects-buttons">
          <button
            type="button"
            ref={undoButton}
            aria-disabled={!commandEnabled("undo", snapshot) || undefined}
            onClick={(event) => {
              if (commandEnabled("undo", editor.snapshot())) {
                runEdit("undo", () => editor.undo(event.timeStamp));
              }
            }}
          >
            Undo
          </button>
        </div>
      )}
      {objects.length === 0 ? (
        <p className="layout-objects-meta">Nothing is placed in this layout yet.</p>
      ) : groups.length === 0 ? (
        <p className="layout-objects-meta">No placed objects match “{query}”.</p>
      ) : (
        <>
          <p className="layout-objects-meta" id={`${id}-help`}>
            {objectCount(shownCount)}. Use the arrow keys to move between objects and their actions.
          </p>
          {grouping === "table" && tables.length === 0 && (
            <p className="layout-objects-meta">
              This layout has no tables yet. Group by type or add tables in Plan.
            </p>
          )}
          <div
            onKeyDown={navigateObjects}
            aria-describedby={`${id}-help`}
            role="group"
            aria-label="Placed objects"
          >
            {groups.map((group) => {
              const key = groupKey(group);
              const folded = collapsed.has(key);
              const limit = limits.get(key) ?? PAGE_SIZE;
              return (
                <details
                  key={key}
                  className="layout-objects-group"
                  open={!folded}
                  onToggle={(event) => {
                    const closed = !event.currentTarget.open;
                    setCollapsed((previous) => {
                      if (previous.has(key) === closed) return previous;
                      const next = new Set(previous);
                      if (closed) next.add(key);
                      else next.delete(key);
                      return next;
                    });
                  }}
                >
                  <summary>
                    <h3>
                      {group.name}{" "}
                      <span className="layout-objects-count">({group.objects.length})</span>
                    </h3>
                  </summary>
                  {!folded && (
                    <>
                      <ul className="layout-objects-list" aria-label={group.name}>
                        {group.objects.slice(0, limit).map((object) => {
                          const tabIndex = object.id === tabStop ? 0 : -1;
                          return (
                            <li
                              key={object.id}
                              data-layout-object={object.id}
                              data-selected={object.selected ? "" : undefined}
                              onFocus={() => setActive(object.id)}
                            >
                              <button
                                type="button"
                                className="layout-object"
                                tabIndex={tabIndex}
                                aria-pressed={object.selected}
                                aria-disabled={object.unavailable !== null || undefined}
                                data-action="layout-object-select"
                                onClick={() => select(object)}
                              >
                                <span className="layout-object-name">{object.name}</span>{" "}
                                <span className="layout-objects-meta">
                                  {[
                                    object.location,
                                    grouping === "table" ? object.detail : object.tableName,
                                    object.group === null ? "" : `Group ${object.group}`,
                                    object.unavailable ?? "",
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              </button>
                              <div className="layout-object-actions">
                                <button
                                  type="button"
                                  tabIndex={tabIndex}
                                  aria-label={`Frame ${object.name}, ${object.location}`}
                                  data-action="layout-object-frame"
                                  onClick={() => frame(object)}
                                >
                                  Frame
                                </button>
                                <button
                                  type="button"
                                  tabIndex={tabIndex}
                                  aria-label={`Edit ${object.name}, ${object.location}`}
                                  aria-disabled={object.unavailable !== null || undefined}
                                  data-action="layout-object-edit"
                                  onClick={() => edit(object)}
                                >
                                  Edit
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                      {group.objects.length > limit && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = group.objects[limit];
                            setLimits((previous) => new Map(previous).set(key, limit + PAGE_SIZE));
                            announce(
                              `Showing ${Math.min(limit + PAGE_SIZE, group.objects.length)} of ${objectCount(group.objects.length)} in ${group.name}.`,
                            );
                            if (next !== undefined) {
                              requestFocus({ kind: "object", id: next.id });
                            }
                          }}
                        >
                          Show more in {group.name} ({group.objects.length - limit} remaining)
                        </button>
                      )}
                    </>
                  )}
                </details>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function RenameForm({
  initial,
  placeholder,
  label,
  maxLength,
  disabled,
  onSave,
}: {
  readonly initial: string;
  readonly placeholder: string;
  readonly label: string;
  readonly maxLength: number;
  readonly disabled: boolean;
  readonly onSave: (name: string, time: number) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(initial);
  if (saved !== initial) {
    setSaved(initial);
    setDraft(initial);
  }
  return (
    <form
      className="layout-objects-rename"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(draft, event.timeStamp);
      }}
    >
      <label className="selection-field">
        <span className="selection-field-label">{label}</span>
        <input
          type="text"
          value={draft}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={disabled}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
      </label>
      <button type="submit" disabled={disabled}>
        Save name
      </button>
    </form>
  );
}
