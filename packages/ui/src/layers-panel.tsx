import {
  LAYER_KIND_LABELS,
  LAYER_NAME_MAX_LENGTH,
  NEW_LAYER_KINDS,
  layerIssueText,
  layerRows,
  layersGlance,
  newLayerName,
  type ILayerService,
  type LayerRow,
  type NewLayerKind,
} from "@brr/client";
import type { Issue } from "@brr/schema/decode";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";

function useLayers(layers: ILayerService) {
  const subscribe = (listener: () => void) => layers.subscribe(listener);
  const table = useSyncExternalStore(subscribe, () => layers.table());
  const active = useSyncExternalStore(subscribe, () => layers.activeLayer());
  return { table, active };
}

interface LayerNameProps {
  readonly row: LayerRow;
  readonly disabled: boolean;
  readonly onRename: (name: string) => void;
}

function LayerName({ row, disabled, onRename }: LayerNameProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return (
    <input
      type="text"
      className="layer-name"
      aria-label={`Name of layer ${row.name}`}
      maxLength={LAYER_NAME_MAX_LENGTH}
      disabled={disabled}
      value={draft ?? row.name}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        const kept = cancelled.current;
        cancelled.current = false;
        setDraft(null);
        if (!kept && draft !== null && draft.trim() !== "" && draft !== row.name) onRename(draft);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") cancelled.current = true;
        if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
      }}
    />
  );
}

interface LayerRowViewProps {
  readonly row: LayerRow;
  readonly layers: ILayerService;
  readonly readOnly: boolean;
  readonly activeGroup: string;
  readonly report: (issues: ReadonlyArray<Issue>) => void;
}

function LayerRowView({ row, layers, readOnly, activeGroup, report }: LayerRowViewProps) {
  return (
    <tr
      data-layer={row.id}
      data-kind={row.kind}
      data-hidden={row.visible ? undefined : ""}
      data-locked={row.locked ? "" : undefined}
    >
      <td className="layer-label">
        <LayerName
          row={row}
          disabled={readOnly}
          onRename={(name) => report(layers.rename(row.id, name))}
        />
        <span className="layer-kind">{row.kindLabel}</span>
      </td>
      <td>
        <input
          type="checkbox"
          aria-label={`Show ${row.name}`}
          checked={row.visible}
          disabled={readOnly}
          onChange={(event) => report(layers.setVisible(row.id, event.currentTarget.checked))}
        />
      </td>
      <td>
        <input
          type="checkbox"
          aria-label={`Lock ${row.name}`}
          checked={row.locked}
          disabled={readOnly}
          onChange={(event) => report(layers.setLocked(row.id, event.currentTarget.checked))}
        />
      </td>
      <td>
        {row.kind === "parts" && (
          <input
            type="radio"
            name={activeGroup}
            aria-label={`Add new parts to ${row.name}`}
            checked={row.active}
            disabled={readOnly}
            onChange={() => report(layers.setActiveLayer(row.id))}
          />
        )}
      </td>
      <td className="layer-order">
        <button
          type="button"
          aria-label={`Move ${row.name} up`}
          title="Draw above the layer over it"
          disabled={readOnly || row.onTop}
          onClick={() => report(layers.move(row.id, row.position + 1))}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label={`Move ${row.name} down`}
          title="Draw below the layer under it"
          disabled={readOnly || row.atBottom}
          onClick={() => report(layers.move(row.id, row.position - 1))}
        >
          ↓
        </button>
      </td>
    </tr>
  );
}

interface AddLayerProps {
  readonly layers: ILayerService;
  readonly readOnly: boolean;
  readonly report: (issues: ReadonlyArray<Issue>) => void;
}

function AddLayer({ layers, readOnly, report }: AddLayerProps) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<NewLayerKind>("parts");
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const typed = name.trim();
    const created = layers.create(typed === "" ? newLayerName(layers.table(), kind) : typed, kind);
    report(created.ok ? [] : created.issues);
    if (created.ok) setName("");
  };
  return (
    <form className="layer-add" aria-label="Add a layer" onSubmit={onSubmit}>
      <input
        type="text"
        aria-label="New layer name"
        placeholder={newLayerName(layers.table(), kind)}
        maxLength={LAYER_NAME_MAX_LENGTH}
        value={name}
        disabled={readOnly}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <select
        aria-label="New layer kind"
        value={kind}
        disabled={readOnly}
        onChange={(event) => {
          const chosen = NEW_LAYER_KINDS.find((option) => option === event.currentTarget.value);
          if (chosen) setKind(chosen);
        }}
      >
        {NEW_LAYER_KINDS.map((option) => (
          <option key={option} value={option}>
            {LAYER_KIND_LABELS[option]}
          </option>
        ))}
      </select>
      <button type="submit" disabled={readOnly}>
        Add layer
      </button>
    </form>
  );
}

interface LayersPanelProps {
  readonly layers: ILayerService;
  readonly readOnly: boolean;
  readonly opening: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly revealed: number;
}

export function LayersPanel({
  layers,
  readOnly,
  opening,
  open,
  onOpenChange,
  revealed,
}: LayersPanelProps) {
  const { table, active } = useLayers(layers);
  const [issue, setIssue] = useState<string | null>(null);
  const panel = useRef<HTMLDetailsElement>(null);
  const activeGroup = useId();
  useEffect(() => {
    if (revealed === 0) return;
    const element = panel.current;
    element?.scrollIntoView({ block: "nearest" });
    element?.querySelector("summary")?.focus();
  }, [revealed]);
  const report = (issues: ReadonlyArray<Issue>): void => setIssue(layerIssueText(issues));
  return (
    <details
      ref={panel}
      className="layers-panel"
      aria-label="Layers"
      open={open}
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
    >
      <summary>
        <h2>Layers</h2>
        <span className="layers-glance">{layersGlance(table)}</span>
      </summary>
      {open && (
        <>
          <table className="layer-table">
            <thead>
              <tr>
                <th scope="col">Layer</th>
                <th scope="col">Shown</th>
                <th scope="col">Locked</th>
                <th scope="col">Add to</th>
                <th scope="col">Order</th>
              </tr>
            </thead>
            <tbody>
              {layerRows(table, active).map((row) => (
                <LayerRowView
                  key={row.id}
                  row={row}
                  layers={layers}
                  readOnly={readOnly}
                  activeGroup={activeGroup}
                  report={report}
                />
              ))}
            </tbody>
          </table>
          <AddLayer layers={layers} readOnly={readOnly} report={report} />
          {issue !== null && (
            <p className="layers-issue" role="alert">
              {issue}
            </p>
          )}
          {readOnly && (
            <p className="layers-note">
              {opening
                ? "This world is still opening, so its layers can't change until every model is in."
                : "This world is open in another tab, so its layers can't change here."}
            </p>
          )}
        </>
      )}
    </details>
  );
}
