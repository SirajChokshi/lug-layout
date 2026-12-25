import {
  EACH_TABLE_AREA,
  ROOM_AREA,
  TABLES_AREA,
  MAX_OVERLAP_MM,
  MAX_PIXELS_PER_STUD,
  MIN_OVERLAP_MM,
  MIN_PIXELS_PER_STUD,
  PAPER_SIZES,
  SHEET_LAYER_IDS,
  TILED_SCALE_DENOMINATORS,
  layoutIn,
  scaleText,
  sheetLayoutProblems,
  type IEditor,
  type IPlanSheetService,
  type ISheetSets,
  type OrientationChoice,
  type PlanRegion,
  type SheetArea,
  type SheetContent,
  type SheetDownload,
  type SheetFile,
  type SheetFormat,
  type SheetLayerId,
  type PixelsPerStudChoice,
  type SheetLayout,
  type SheetLayoutChoices,
  type SheetRequest,
  type SheetSet,
  type SheetSetPatch,
} from "@brr/client";
import { useState, useSyncExternalStore } from "react";
import { downloadBlob } from "./download.ts";

type SheetMode = SheetLayout["kind"];

const MODES: ReadonlyArray<{ readonly id: SheetMode; readonly label: string }> = [
  { id: "tiled", label: "Tiled" },
  { id: "fit", label: "Fit to a page" },
  { id: "whole", label: "One 1:1 sheet" },
  { id: "image", label: "Image" },
];

const ORIENTATIONS: ReadonlyArray<{ readonly id: OrientationChoice; readonly label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
];

const FORMATS: ReadonlyArray<{ readonly id: SheetFormat; readonly label: string }> = [
  { id: "pdf", label: "PDF" },
  { id: "svg", label: "SVG" },
  { id: "png", label: "PNG" },
];

const CONTENTS: ReadonlyArray<{ readonly id: SheetContent; readonly label: string }> = [
  { id: "placements", label: "Plan and key" },
  { id: "tables", label: "Table plan" },
];

const LAYER_LABELS: Readonly<Record<SheetLayerId, string>> = {
  room: "Room",
  aisles: "Aisles",
  tables: "Tables",
  obstacles: "Obstacles",
  roadway: "Roadway",
  models: "Models",
  track: "Track",
  ramps: "Suggested ramps",
  notes: "Zones, labels and rulers",
  dimensions: "Dimensions",
  numbers: "Placement numbers",
  "table-numbers": "Table numbers",
};

const PAPERS = PAPER_SIZES.map(({ id, name }) => ({ id, label: name }));

function ChoiceField<Id extends string>({
  label,
  name,
  options,
  value,
  disabled,
  onChoose,
}: {
  readonly label: string;
  readonly name: string;
  readonly options: ReadonlyArray<{ readonly id: Id; readonly label: string }>;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChoose: (id: Id) => void;
}) {
  return (
    <label className="mm-field">
      {label}
      <select
        name={name}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const chosen = options.find((option) => option.id === event.target.value);
          if (chosen) onChoose(chosen.id);
        }}
      >
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function pixelsPerStudOf(value: string): PixelsPerStudChoice {
  return value === "" ? "auto" : Number(value);
}

interface AreaOption {
  readonly id: string;
  readonly label: string;
  readonly area: SheetArea;
}

function areaId(area: SheetArea): string {
  return area.kind === "table" ? `table:${area.tableId}` : area.kind;
}

function areaOptions(plan: PlanRegion): ReadonlyArray<AreaOption> {
  const tables = plan.footprint.tables.map((table) => ({
    area: { kind: "table", tableId: table.id } as const,
    label: `Table ${table.number} only`,
  }));
  return [
    { area: TABLES_AREA, label: "The tables" },
    { area: EACH_TABLE_AREA, label: "Each table" },
    { area: ROOM_AREA, label: "The room" },
    ...tables,
  ].map((option) => ({ ...option, id: areaId(option.area) }));
}

function requestOf(set: SheetSet): SheetRequest {
  return {
    selection: { name: set.name, content: set.content, area: set.area, layers: set.layers },
    layout: set.layout,
    format: set.format,
  };
}

function savedLines(file: SheetFile, format: SheetFormat): ReadonlyArray<string> {
  const print = format === "png" ? "" : " · print at 100%";
  return [
    `Saved ${file.pages === 1 ? "1 page" : `${file.pages} pages`} as ${file.fileName}${print}`,
    ...file.notes,
  ];
}

function useSheetSetsVersion(sheetSets: ISheetSets): number {
  return useSyncExternalStore(
    (listener) => sheetSets.subscribe(listener),
    () => sheetSets.version(),
  );
}

export function PrintSheets({
  editor,
  sheets,
  sheetSets,
  plan,
}: {
  readonly editor: IEditor;
  readonly sheets: IPlanSheetService;
  readonly sheetSets: ISheetSets;
  readonly plan: PlanRegion;
}) {
  useSheetSetsVersion(sheetSets);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [saved, setSaved] = useState<ReadonlyArray<string>>([]);
  const [refused, setRefused] = useState<ReadonlyArray<string>>([]);
  if (sheetSets.loading()) {
    return (
      <section className="print-sheets" aria-label="Print sheets">
        <h3>Print sheets</h3>
        <p className="plan-meta">Loading this world's sheets…</p>
      </section>
    );
  }
  const reloading = sheetSets.reloading();
  const sets = sheetSets.sets(plan.id);
  const chosen = sets.find((set) => set.id === chosenId) ?? sets[0] ?? null;
  const show = (id: string | null): void => {
    setSaved([]);
    setRefused([]);
    setChosenId(id);
  };
  const add = (): void => {
    if (!reloading) show(sheetSets.add(plan.id).id);
  };
  if (!chosen) {
    return (
      <section className="print-sheets" aria-label="Print sheets" aria-busy={reloading}>
        <h3>Print sheets</h3>
        <p className="plan-meta">This plan has no sheets.</p>
        <button type="button" data-action="add-sheet" disabled={reloading} onClick={add}>
          Add sheet
        </button>
      </section>
    );
  }
  const update = (patch: SheetSetPatch): void => {
    if (reloading) return;
    setSaved([]);
    sheetSets.update(plan.id, chosen.id, patch);
  };
  const areas = areaOptions(plan);
  const { choices } = chosen;
  const mode = chosen.layout.kind;
  const choose = (patch: Partial<SheetLayoutChoices>): void =>
    update({ layout: layoutIn(mode, { ...choices, ...patch }) });
  const problems = sheetLayoutProblems(chosen.layout);
  const onPaper = mode === "fit" || mode === "tiled";
  const tiled = mode === "tiled";
  const image = mode === "image";
  const allValid = sets.every((set) => sheetLayoutProblems(set.layout).length === 0);
  const save = (outcome: SheetDownload, format: SheetFormat): void => {
    if (!outcome.ok) {
      setRefused(outcome.refused);
      setSaved([]);
      return;
    }
    const { file } = outcome;
    setRefused([]);
    downloadBlob(file.fileName, new Blob([file.bytes.slice()], { type: file.mimeType }));
    setSaved(savedLines(file, format));
  };
  const clearOutcome = (): void => {
    setRefused([]);
    setSaved([]);
  };
  return (
    <section className="print-sheets" aria-label="Print sheets" aria-busy={reloading}>
      <h3>Print sheets</h3>
      <div className="plan-grid">
        <label className="mm-field">
          Sheet
          <select name="sheet-set" value={chosen.id} onChange={(event) => show(event.target.value)}>
            {sets.map((set) => (
              <option key={set.id} value={set.id}>
                {set.name || "Untitled"}
              </option>
            ))}
          </select>
        </label>
        <label className="mm-field">
          Name
          <input
            name="sheet-name"
            value={chosen.name}
            disabled={reloading}
            onChange={(event) => update({ name: event.target.value })}
          />
        </label>
        <ChoiceField
          label="Shows"
          name="sheet-content"
          options={CONTENTS}
          value={chosen.content}
          disabled={reloading}
          onChoose={(content) => update({ content })}
        />
        <label className="mm-field">
          Area
          <select
            name="sheet-area"
            value={areaId(chosen.area)}
            disabled={reloading}
            onChange={(event) => {
              const area = areas.find((option) => option.id === event.target.value)?.area;
              if (area) update({ area });
            }}
          >
            {areas.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
            {areas.some((option) => option.id === areaId(chosen.area)) ? null : (
              <option value={areaId(chosen.area)}>A removed table</option>
            )}
          </select>
        </label>
        <ChoiceField
          label="Layout"
          name="sheet-layout"
          options={MODES}
          value={mode}
          disabled={reloading}
          onChoose={(next) =>
            update({
              layout: layoutIn(next, choices),
              ...(next === "image" ? { format: "png" } : {}),
            })
          }
        />
        <ChoiceField
          label="Paper"
          name="sheet-paper"
          options={PAPERS}
          value={choices.paper}
          disabled={reloading || !onPaper}
          onChoose={(paper) => choose({ paper })}
        />
        <ChoiceField
          label="Orientation"
          name="sheet-orientation"
          options={ORIENTATIONS}
          value={choices.orientation}
          disabled={reloading || !onPaper}
          onChoose={(orientation) => choose({ orientation })}
        />
        <label className="mm-field">
          Scale
          <select
            name="sheet-scale"
            value={choices.denominator}
            disabled={reloading || !tiled}
            onChange={(event) => choose({ denominator: Number(event.target.value) })}
          >
            {TILED_SCALE_DENOMINATORS.map((option) => (
              <option key={option} value={option}>
                {scaleText(option)}
              </option>
            ))}
          </select>
        </label>
        <label className="mm-field">
          Overlap mm
          <input
            name="sheet-overlap"
            type="number"
            min={MIN_OVERLAP_MM}
            max={MAX_OVERLAP_MM}
            step={1}
            value={choices.overlapMm}
            disabled={reloading || !tiled}
            onChange={(event) => choose({ overlapMm: Number(event.target.value) })}
          />
        </label>
        <label className="mm-field">
          Pixels per stud
          <input
            name="sheet-pixels-per-stud"
            type="number"
            min={MIN_PIXELS_PER_STUD}
            max={MAX_PIXELS_PER_STUD}
            step={1}
            value={choices.pixelsPerStud === "auto" ? "" : choices.pixelsPerStud}
            placeholder="Auto"
            disabled={reloading || !image}
            onChange={(event) => choose({ pixelsPerStud: pixelsPerStudOf(event.target.value) })}
          />
        </label>
        <ChoiceField
          label="Format"
          name="sheet-format"
          options={FORMATS}
          value={chosen.format}
          disabled={reloading}
          onChoose={(format) => update({ format })}
        />
      </div>
      <fieldset className="sheet-layers">
        <legend>Layers on this sheet</legend>
        {SHEET_LAYER_IDS.map((layer) => (
          <label key={layer}>
            <input
              type="checkbox"
              name={`sheet-layer-${layer}`}
              checked={chosen.layers.includes(layer)}
              disabled={reloading}
              onChange={(event) =>
                update({
                  layers: event.target.checked
                    ? [...chosen.layers, layer]
                    : chosen.layers.filter((shown) => shown !== layer),
                })
              }
            />
            {LAYER_LABELS[layer]}
          </label>
        ))}
      </fieldset>
      {problems.map((problem) => (
        <p key={problem} className="plan-errors">
          {problem}
        </p>
      ))}
      <div className="plan-actions">
        <button
          type="button"
          data-action="download-sheets"
          disabled={problems.length > 0}
          title="With title block, legend and key"
          onClick={() => {
            clearOutcome();
            void sheets
              .download(editor, plan.id, requestOf(chosen))
              .then((outcome) => save(outcome, chosen.format));
          }}
        >
          Download sheet
        </button>
        <button
          type="button"
          data-action="download-all-sheets"
          disabled={!allValid}
          title="Every sheet in one file"
          onClick={() => {
            clearOutcome();
            void sheets
              .downloadAll(editor, plan.id, sets.map(requestOf), chosen.format)
              .then((outcome) => save(outcome, chosen.format));
          }}
        >
          Download all sheets
        </button>
      </div>
      <div className="plan-actions">
        <button type="button" data-action="add-sheet" disabled={reloading} onClick={add}>
          Add sheet
        </button>
        <button
          type="button"
          data-action="remove-sheet"
          disabled={reloading}
          onClick={() => {
            if (reloading) return;
            sheetSets.remove(plan.id, chosen.id);
            show(null);
          }}
        >
          Delete sheet
        </button>
      </div>
      <div role="status">
        {refused.map((line) => (
          <p key={line} className="plan-errors" data-sheet-refused="">
            {line}
          </p>
        ))}
        {saved.map((line) => (
          <p key={line} className="plan-meta">
            {line}
          </p>
        ))}
      </div>
    </section>
  );
}
