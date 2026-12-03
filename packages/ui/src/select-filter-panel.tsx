import type {
  EditorSnapshot,
  IEditor,
  ILayerService,
  SelectKinds,
  SelectShape,
  SelectionFilter,
} from "@brr/client";
import { useId, useSyncExternalStore } from "react";

const KINDS: ReadonlyArray<{ readonly kinds: SelectKinds; readonly label: string }> = [
  { kinds: "everything", label: "Everything" },
  { kinds: "track", label: "Track" },
  { kinds: "models", label: "Models" },
];

const SHAPES: ReadonlyArray<{ readonly shape: SelectShape; readonly label: string }> = [
  { shape: "box", label: "Box" },
  { shape: "side", label: "One side" },
];

const SHAPE_HINTS: Readonly<Record<SelectShape, string>> = {
  box: "Drag rightward to take what's fully inside, leftward to take what the box touches.",
  side: "Drag from a line toward the side you want: everything past the line is taken.",
};

const ANY_LAYER = "";

export function SelectFilterPanel({
  editor,
  snapshot,
  layers,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
  readonly layers: ILayerService;
}) {
  const table = useSyncExternalStore(
    (listener) => layers.subscribe(listener),
    () => layers.table(),
  );
  const layerId = useId();
  const filter = snapshot.selectionFilter;
  const partsLayers = table.layers.filter((layer) => layer.kind === "parts");
  const chosenLayer = partsLayers.some((layer) => layer.id === filter.layer) ? filter.layer : null;
  const choose = (patch: Partial<SelectionFilter>): void =>
    editor.setSelectionFilter({ ...filter, ...patch });
  return (
    <section className="inspector select-filter" aria-label="Select filter">
      <h2>Select</h2>
      <div className="selection-segment" role="group" aria-label="Pick">
        {KINDS.map(({ kinds, label }) => (
          <button
            key={kinds}
            type="button"
            data-pick={kinds}
            aria-pressed={filter.kinds === kinds}
            onClick={() => choose({ kinds })}
          >
            {label}
          </button>
        ))}
      </div>
      {partsLayers.length > 1 && (
        <label className="selection-field" htmlFor={layerId}>
          <span className="selection-field-label">Layer</span>
          <select
            id={layerId}
            value={chosenLayer === null ? ANY_LAYER : String(chosenLayer)}
            onChange={(event) =>
              choose({
                layer: event.target.value === ANY_LAYER ? null : Number(event.target.value),
              })
            }
          >
            <option value={ANY_LAYER}>Any layer</option>
            {partsLayers.map((layer) => (
              <option key={layer.id} value={String(layer.id)}>
                {layer.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="selection-segment" role="group" aria-label="Drag">
        {SHAPES.map(({ shape, label }) => (
          <button
            key={shape}
            type="button"
            data-shape={shape}
            aria-pressed={filter.shape === shape}
            onClick={() => choose({ shape })}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="select-filter-hint">{SHAPE_HINTS[filter.shape]}</p>
    </section>
  );
}
