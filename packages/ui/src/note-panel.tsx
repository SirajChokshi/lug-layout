import {
  STUD_LDU,
  type IContributorRoster,
  type IEditor,
  type INoteEditSession,
  type LegendEntry,
  type NoteToolView,
  type RulerEndView,
  type SelectedNoteView,
} from "@brr/client";
import { useDraftText } from "./use-draft-text.ts";
import type { ShellSnapshot } from "./use-editor.ts";
import type { NoteRecordV2 } from "@brr/schema/world";
import { useEffect, useRef } from "react";
import { OwnerField } from "./builders.tsx";
import { StudField } from "./editor-panels.tsx";

type NoteBodyOf<K extends NoteRecordV2["kind"]> = Omit<
  Extract<NoteRecordV2, { readonly kind: K }>,
  "index"
>;

const DEFAULT_LEGEND_COLOR = "#d9822b";

const QUARTER_TURNS = [0, 1, 2, 3] as const;
const DEGREES_PER_QUARTER_TURN = 90;

const TITLES: Readonly<Record<NoteRecordV2["kind"], string>> = {
  zone: "Zone",
  text: "Label",
  ruler: "Ruler",
  legend: "Legend",
};

function endText({ x, z, model }: RulerEndView): string {
  const at = `${x / STUD_LDU}, ${z / STUD_LDU} studs`;
  return model === null ? `free, at ${at}` : `on ${model}, at ${at}`;
}

interface TextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly focus: boolean;
  readonly onCommit: (value: string) => void;
}

function TextField({ label, value, focus, onCommit }: TextFieldProps) {
  const text = useDraftText(value, onCommit);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focus) return;
    input.current?.focus();
    input.current?.select();
  }, [focus]);
  return (
    <label className="selection-field">
      <span className="selection-field-label">{label}</span>
      <input ref={input} type="text" {...text} />
    </label>
  );
}

interface ColorFieldProps {
  readonly value: string;
  readonly onCommit: (color: string) => void;
}

function ColorField({ value, onCommit }: ColorFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(onCommit);
  useEffect(() => {
    latest.current = onCommit;
  });
  useEffect(() => {
    if (input.current) input.current.value = value;
  }, [value]);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const changed = (): void => latest.current(element.value.toLowerCase());
    element.addEventListener("change", changed);
    return () => element.removeEventListener("change", changed);
  }, []);
  return (
    <label className="selection-field">
      <span className="selection-field-label">Colour</span>
      <input ref={input} type="color" defaultValue={value} />
    </label>
  );
}

function LegendFields({
  notes,
  id,
  legend,
  focus,
}: {
  readonly notes: INoteEditSession;
  readonly id: string;
  readonly legend: NoteBodyOf<"legend">;
  readonly focus: boolean;
}) {
  const { entries } = legend;
  const replace = (row: number, patch: Partial<LegendEntry>) =>
    notes.updateSelected({
      ...legend,
      entries: entries.map((entry, i) => (i === row ? { ...entry, ...patch } : entry)),
    });
  const fromZones = notes.legendEntries();
  return (
    <>
      <TextField
        key={id}
        label="Title"
        value={legend.title ?? ""}
        focus={focus}
        onCommit={(title) => {
          const { title: _previous, ...untitled } = legend;
          const trimmed = title.trim();
          notes.updateSelected(trimmed === "" ? untitled : { ...untitled, title: trimmed });
        }}
      />
      {entries.map((entry, row) => (
        <div key={row} className="legend-row">
          <ColorField value={entry.color} onCommit={(color) => replace(row, { color })} />
          <TextField
            label={`Row ${row + 1}`}
            value={entry.label}
            focus={false}
            onCommit={(label) => replace(row, { label: label.trim() })}
          />
          <button
            type="button"
            aria-label={`Remove row ${row + 1}`}
            disabled={entries.length === 1}
            onClick={() =>
              notes.updateSelected({ ...legend, entries: entries.filter((_, i) => i !== row) })
            }
          >
            Remove
          </button>
        </div>
      ))}
      <div className="selection-actions">
        <button
          type="button"
          onClick={() =>
            notes.updateSelected({
              ...legend,
              entries: [...entries, { color: legendColor(entries), label: "New row" }],
            })
          }
        >
          Add row
        </button>
        <button
          type="button"
          disabled={fromZones.length === 0}
          onClick={() => notes.updateSelected({ ...legend, entries: [...fromZones] })}
        >
          Use zone colours
        </button>
      </div>
    </>
  );
}

function legendColor(entries: ReadonlyArray<LegendEntry>): string {
  return entries.at(-1)?.color ?? DEFAULT_LEGEND_COLOR;
}

interface SelectedFieldsProps {
  readonly notes: INoteEditSession;
  readonly roster: IContributorRoster;
  readonly selected: SelectedNoteView;
}

function SelectedFields({ notes, roster, selected }: SelectedFieldsProps) {
  const { id, note } = selected;
  switch (note.kind) {
    case "zone": {
      const { index: _index, ...zone } = note;
      return (
        <>
          <TextField
            key={id}
            label="Name"
            value={zone.name}
            focus={false}
            onCommit={(name) => notes.updateSelected({ ...zone, name })}
          />
          <div className="selection-fields">
            <ColorField
              value={zone.color}
              onCommit={(color) => notes.updateSelected({ ...zone, color })}
            />
          </div>
          <OwnerField
            key={`owner ${id}`}
            roster={roster}
            owner={zone.owner ?? null}
            mixed={false}
            disabled={false}
            onChange={(owner) => {
              const { owner: _previous, ...unowned } = zone;
              notes.updateSelected(owner === null ? unowned : { ...unowned, owner });
            }}
          />
        </>
      );
    }
    case "text": {
      const { index: _index, ...text } = note;
      return (
        <>
          <TextField
            key={id}
            label="Text"
            value={text.text}
            focus={selected.fresh}
            onCommit={(value) => notes.updateSelected({ ...text, text: value })}
          />
          <div className="selection-fields">
            <StudField
              label="Height, studs"
              value={text.heightStuds}
              owner={id}
              disabled={false}
              onCommit={(heightStuds) => notes.updateSelected({ ...text, heightStuds })}
            />
            <ColorField
              value={text.color}
              onCommit={(color) => notes.updateSelected({ ...text, color })}
            />
          </div>
          <div className="selection-segment" role="group" aria-label="Rotation">
            {QUARTER_TURNS.map((rot) => (
              <button
                key={rot}
                type="button"
                aria-pressed={text.rot === rot}
                onClick={() => notes.updateSelected({ ...text, rot })}
              >
                {rot * DEGREES_PER_QUARTER_TURN}°
              </button>
            ))}
          </div>
        </>
      );
    }
    case "ruler": {
      const { index: _index, ...ruler } = note;
      return (
        <>
          <dl>
            <div>
              <dt>Length</dt>
              <dd>{selected.length}</dd>
            </div>
            <div>
              <dt>From</dt>
              <dd>{selected.ends && endText(selected.ends.from)}</dd>
            </div>
            <div>
              <dt>To</dt>
              <dd>{selected.ends && endText(selected.ends.to)}</dd>
            </div>
          </dl>
          <div className="selection-fields">
            <ColorField
              value={ruler.color}
              onCommit={(color) => notes.updateSelected({ ...ruler, color })}
            />
          </div>
        </>
      );
    }
    case "legend": {
      const { index: _index, ...legend } = note;
      return <LegendFields notes={notes} id={id} legend={legend} focus={selected.fresh} />;
    }
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled note ${String(unhandled)}`);
    }
  }
}

function NoteOwner({
  notes,
  roster,
  note,
}: {
  readonly notes: INoteEditSession;
  readonly roster: IContributorRoster;
  readonly note: NoteRecordV2;
}) {
  return (
    <OwnerField
      roster={roster}
      owner={note.owner ?? null}
      mixed={false}
      disabled={false}
      onChange={(owner) => {
        const { index: _index, owner: _previous, ...unowned } = note;
        notes.updateSelected(owner === null ? unowned : { ...unowned, owner });
      }}
    />
  );
}

interface NewNoteFieldsProps {
  readonly notes: INoteEditSession;
  readonly view: NoteToolView;
}

function NewNoteFields({ notes, view }: NewNoteFieldsProps) {
  const { style, tool } = view;
  return (
    <>
      {tool === "legend" && (
        <p className="note-legend-hint">Click the layout to add a legend of your zones' colours.</p>
      )}
      <div className="selection-fields">
        {tool === "zone" && (
          <ColorField
            value={style.zoneColor}
            onCommit={(zoneColor) => notes.setStyle({ zoneColor })}
          />
        )}
        {tool === "text" && (
          <>
            <ColorField
              value={style.textColor}
              onCommit={(textColor) => notes.setStyle({ textColor })}
            />
            <StudField
              label="Height, studs"
              value={style.textHeightStuds}
              owner="new-label"
              disabled={false}
              onCommit={(textHeightStuds) => notes.setStyle({ textHeightStuds })}
            />
          </>
        )}
        {tool === "ruler" && (
          <ColorField
            value={style.rulerColor}
            onCommit={(rulerColor) => notes.setStyle({ rulerColor })}
          />
        )}
      </div>
    </>
  );
}

interface NotePanelProps {
  readonly editor: IEditor;
  readonly notes: INoteEditSession;
  readonly roster: IContributorRoster;
  readonly snapshot: ShellSnapshot;
}

export function NotePanel({ editor, notes, roster, snapshot }: NotePanelProps) {
  const view = snapshot.noteTool;
  if (!view) return null;
  const { selected } = view;
  const title = selected ? TITLES[selected.note.kind] : `New ${TITLES[view.tool].toLowerCase()}`;
  return (
    <section
      className="inspector selection-panel note-panel"
      aria-label="Notes"
      data-note-tool={view.tool}
    >
      <h2>{title}</h2>
      {view.layers.length > 1 && (
        <label className="selection-field">
          <span className="selection-field-label">Notes layer</span>
          <select
            value={view.layer ?? ""}
            onChange={(event) => notes.setLayer(Number(event.currentTarget.value))}
          >
            {view.layers.map((layer) => (
              <option key={layer.id} value={layer.id} disabled={!layer.visible || layer.locked}>
                {layer.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {view.refusal !== null && <p role="alert">{view.refusal}</p>}
      {selected ? (
        <>
          <SelectedFields notes={notes} roster={roster} selected={selected} />
          {selected.note.kind !== "zone" && (
            <NoteOwner
              key={`owner ${selected.id}`}
              notes={notes}
              roster={roster}
              note={selected.note}
            />
          )}
          <div className="selection-actions">
            <button
              type="button"
              className="selection-delete"
              onClick={(event) => editor.deleteSelection(event.timeStamp)}
            >
              Delete
            </button>
          </div>
        </>
      ) : (
        <NewNoteFields notes={notes} view={view} />
      )}
    </section>
  );
}
