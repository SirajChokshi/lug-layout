import {
  LAYER_KIND_LABELS,
  LAYER_NAME_MAX_LENGTH,
  NEW_LAYER_KINDS,
  layerIssueText,
  layerRows,
  layersGlance,
  newLayerName,
  type IEditor,
  type ILayerService,
  type LayerRow,
  type NewLayerKind,
} from "@brr/client";
import type { Issue } from "@brr/schema/decode";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "./icons/icon.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import { Menu } from "./menu.tsx";

function useLayers(layers: ILayerService) {
  const subscribe = (listener: () => void) => layers.subscribe(listener);
  const table = useSyncExternalStore(subscribe, () => layers.table());
  const active = useSyncExternalStore(subscribe, () => layers.activeLayer());
  return { table, active };
}

interface LayerNameProps {
  readonly row: LayerRow;
  readonly onRename: (name: string) => void;
  readonly onDone: (byKey: boolean) => void;
}

function LayerName({ row, onRename, onDone }: LayerNameProps) {
  const [draft, setDraft] = useState(row.name);
  const ended = useRef<"cancel" | "key" | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <input
      type="text"
      className="layer-name-field"
      aria-label={`Name of layer ${row.name}`}
      maxLength={LAYER_NAME_MAX_LENGTH}
      value={draft}
      ref={field}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        const how = ended.current;
        if (how !== "cancel" && draft.trim() !== "" && draft !== row.name) onRename(draft);
        onDone(how !== null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") ended.current = "cancel";
        if (event.key === "Enter") ended.current = "key";
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

interface LayerRowViewProps {
  readonly row: LayerRow;
  readonly layers: ILayerService;
  readonly readOnly: boolean;
  readonly renaming: boolean;
  readonly onRenaming: (renaming: boolean) => void;
  readonly report: (issues: ReadonlyArray<Issue>) => void;
}

function LayerRowView({ row, layers, readOnly, renaming, onRenaming, report }: LayerRowViewProps) {
  const label = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    label.current?.focus();
  }, [renaming]);
  const parts = row.kind === "parts";
  return (
    <li
      className="layer-row"
      data-layer={row.id}
      data-kind={row.kind}
      data-hidden={row.visible ? undefined : ""}
      data-locked={row.locked ? "" : undefined}
      data-current={row.active ? "" : undefined}
    >
      <button
        type="button"
        className="layer-toggle"
        aria-label={`Show ${row.name}`}
        aria-pressed={row.visible}
        title={row.visible ? "Shown" : "Hidden"}
        disabled={readOnly}
        onClick={() => report(layers.setVisible(row.id, !row.visible))}
      >
        <Icon name={row.visible ? "eye" : "eye-off"} />
      </button>
      <button
        type="button"
        className="layer-toggle"
        aria-label={`Lock ${row.name}`}
        aria-pressed={row.locked}
        title={row.locked ? "Locked" : "Unlocked"}
        disabled={readOnly}
        onClick={() => report(layers.setLocked(row.id, !row.locked))}
      >
        <Icon name={row.locked ? "lock" : "unlock"} />
      </button>
      {renaming ? (
        <LayerName
          row={row}
          onRename={(name) => report(layers.rename(row.id, name))}
          onDone={(byKey) => {
            refocus.current = byKey;
            onRenaming(false);
          }}
        />
      ) : (
        <button
          ref={label}
          type="button"
          className="layer-label"
          aria-label={parts ? `Add new parts to ${row.name}` : `Rename ${row.name}`}
          aria-pressed={parts ? row.active : undefined}
          aria-keyshortcuts="F2"
          title={parts ? "Add new parts here. Double-click or F2 to rename" : "Rename"}
          disabled={readOnly}
          onClick={() => {
            if (!parts) onRenaming(true);
            else if (!row.active) report(layers.setActiveLayer(row.id));
          }}
          onDoubleClick={() => onRenaming(true)}
          onKeyDown={(event) => {
            if (event.key !== "F2") return;
            event.preventDefault();
            onRenaming(true);
          }}
        >
          <span className="layer-name">{row.name}</span>
          <span className="layer-kind">{row.kindLabel}</span>
        </button>
      )}
      <span className="layer-order">
        <button
          type="button"
          className="layer-up"
          aria-label={`Move ${row.name} up`}
          title="Draw above the layer over it"
          disabled={readOnly || row.onTop}
          onClick={() => report(layers.move(row.id, row.position + 1))}
        >
          <Icon name="chevron" />
        </button>
        <button
          type="button"
          className="layer-down"
          aria-label={`Move ${row.name} down`}
          title="Draw below the layer under it"
          disabled={readOnly || row.atBottom}
          onClick={() => report(layers.move(row.id, row.position - 1))}
        >
          <Icon name="chevron" />
        </button>
      </span>
    </li>
  );
}

interface RemoveLayerProps {
  readonly editor: Pick<IEditor, "removeLayer">;
  readonly rows: ReadonlyArray<LayerRow>;
  readonly readOnly: boolean;
  readonly report: (issues: ReadonlyArray<Issue>) => void;
}

function RemoveLayer({ editor, rows, readOnly, report }: RemoveLayerProps) {
  const choices = rows.filter((row) => !row.permanent);
  const [picked, setPicked] = useState<number | null>(null);
  const fallback = choices.find((row) => row.active) ?? choices[0];
  const pickedRow = choices.find((row) => row.id === picked);
  if (picked !== null && !pickedRow) setPicked(fallback?.id ?? null);
  const chosen = pickedRow ?? fallback;
  if (!chosen) return null;
  const remove = (): void => {
    const issues = editor.removeLayer(chosen.id);
    report(issues);
    if (issues.length === 0) setPicked(null);
  };
  return (
    <div className="layer-remove" role="group" aria-label="Remove a layer">
      <select
        aria-label="Layer to remove"
        className="layer-remove-choice"
        value={String(chosen.id)}
        disabled={readOnly}
        onChange={(event) => setPicked(Number(event.currentTarget.value))}
      >
        {choices.map((row) => (
          <option key={row.id} value={String(row.id)}>
            {row.name}
          </option>
        ))}
      </select>
      <button type="button" data-action="remove-layer" disabled={readOnly} onClick={remove}>
        Remove layer
      </button>
    </div>
  );
}

function heldNote(opening: boolean, stopped: boolean, partUnread: boolean): string {
  if (stopped) return "The editor stopped, so its layers can't change until the page is reloaded.";
  if (opening) {
    return "This world is still opening, so its layers can't change until every placed model is in.";
  }
  return partUnread
    ? "Part of this world can't be read, so its layers can't change here."
    : "This world is open in another tab, so its layers can't change here.";
}

interface LayersPanelProps {
  readonly editor: Pick<IEditor, "removeLayer">;
  readonly layers: ILayerService;
  readonly readOnly: boolean;
  readonly opening: boolean;
  readonly stopped: boolean;
  readonly partUnread?: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly revealed: number;
}

export function LayersPanel({
  editor,
  layers,
  readOnly,
  opening,
  stopped,
  partUnread = false,
  open,
  onOpenChange,
  revealed,
}: LayersPanelProps) {
  const { table, active } = useLayers(layers);
  const [issue, setIssue] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  if (readOnly && renaming !== null) setRenaming(null);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (revealed === 0) return;
    const element = panel.current;
    element?.scrollIntoView({ block: "nearest" });
    element?.querySelector("summary")?.focus();
  }, [revealed]);
  const report = (issues: ReadonlyArray<Issue>): void => setIssue(layerIssueText(issues));
  const add = (kind: NewLayerKind): void => {
    const created = layers.create(newLayerName(layers.table(), kind), kind);
    report(created.ok ? [] : created.issues);
    if (created.ok) setRenaming(created.value);
  };
  const rows = layerRows(table, active);
  return (
    <InspectorSection
      ref={panel}
      title="Layers"
      className="layers-panel"
      glance={layersGlance(table)}
      open={open}
      onOpenChange={onOpenChange}
      actions={
        readOnly ? undefined : (
          <Menu
            label="Add a layer"
            trigger={{ title: "Add a layer", content: <Icon name="plus" /> }}
            items={() =>
              NEW_LAYER_KINDS.map((kind) => ({
                action: `add-${kind}-layer`,
                label: `${LAYER_KIND_LABELS[kind]} layer`,
                onSelect: () => add(kind),
              }))
            }
          />
        )
      }
    >
      {open && (
        <>
          <ul className="layer-list" aria-label="Layers, top first">
            {rows.map((row) => (
              <LayerRowView
                key={row.id}
                row={row}
                layers={layers}
                readOnly={readOnly}
                renaming={renaming === row.id}
                onRenaming={(on) => setRenaming(on ? row.id : null)}
                report={report}
              />
            ))}
          </ul>
          <RemoveLayer editor={editor} rows={rows} readOnly={readOnly} report={report} />
          {issue !== null && (
            <p className="layers-issue" role="alert">
              {issue}
            </p>
          )}
          {readOnly && <p className="layers-note">{heldNote(opening, stopped, partUnread)}</p>}
        </>
      )}
    </InspectorSection>
  );
}
