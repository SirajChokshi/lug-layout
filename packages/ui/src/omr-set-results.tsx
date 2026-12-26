import type {
  IEditor,
  IOmrSetPlacer,
  IPaletteDrag,
  OmrModelView,
  OmrPlacementView,
  OmrSetView,
} from "@brr/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { importModelFiles, MODEL_FILE_ACCEPT } from "./model-files.ts";
import { PaletteDragSurface } from "./palette-drag-surface.tsx";
import { pickDragProps } from "./palette-drag.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const KB = 1024;
const MB = KB * KB;

function downloadSize(bytes: number): string {
  return bytes < MB
    ? `${integer.format(Math.ceil(bytes / KB))} KB`
    : `${(bytes / MB).toFixed(1)} MB`;
}

function modelLabel(model: OmrModelView): string {
  return `${model.variant ?? "LDraw model"} · ${downloadSize(model.bytes)}`;
}

function ImportOwnFile({
  editor,
  disabled,
}: {
  readonly editor: IEditor;
  readonly disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <p className="palette-omr-unmodelled" data-omr-unmodelled>
      No LDraw model yet
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}>
        Import your own file
      </button>
      <input
        ref={input}
        className="world-import"
        type="file"
        accept={MODEL_FILE_ACCEPT}
        aria-label="Import your own file of this set (.io, .ldr, .mpd, .dat)"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          void importModelFiles(editor, files);
        }}
      />
    </p>
  );
}

export function useOmrPlacement(placer: IOmrSetPlacer): OmrPlacementView {
  return useSyncExternalStore(
    (listener) => placer.subscribe(listener),
    () => placer.view(),
  );
}

export function OmrSetRow({
  set,
  placer,
  drag,
  placement,
  editor,
  readOnly,
  highlighted = false,
}: {
  readonly set: OmrSetView;
  readonly placer: IOmrSetPlacer;
  readonly drag: IPaletteDrag;
  readonly placement: OmrPlacementView;
  readonly editor: IEditor;
  readonly readOnly: boolean;
  readonly highlighted?: boolean;
}) {
  const [main, ...variants] = set.models;
  const busy = readOnly || placement.pending !== null;
  const refused = set.models.some((model) => model.file === placement.refused?.file)
    ? placement.refused
    : null;
  const place = (model: OmrModelView): void => void placer.place(set, model);
  const dragged = (model: OmrModelView) =>
    readOnly ? {} : pickDragProps(drag, model.file, () => placer.place(set, model));
  const loading = (model: OmrModelView): string =>
    placement.pending === model.file ? "loading…" : modelLabel(model);
  const heading = (
    <>
      <span className="palette-result-title">
        <span className="palette-number">{set.number}</span>
        {set.name}
      </span>
      <span className="palette-result-meta">
        <span className="palette-tag">{set.theme.join(" › ")}</span>
        <span>{set.year}</span>
        <span>{integer.format(set.parts)} parts</span>
        {main ? (
          <span>{loading(main)}</span>
        ) : (
          <span className="part-badge" data-badge="no-model">
            no LDraw model
          </span>
        )}
      </span>
    </>
  );
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  return (
    <li
      ref={rowRef}
      className="palette-result library-part"
      data-omr-set={set.number}
      data-modelled={main !== undefined}
      data-highlighted={highlighted}
    >
      {main ? (
        <button
          type="button"
          className="palette-result-main"
          data-omr-model={main.file}
          disabled={busy}
          aria-busy={placement.pending === main.file}
          title={`Download the LDraw model of ${set.name} and place it`}
          onClick={() => place(main)}
          {...dragged(main)}
        >
          <PaletteDragSurface draggable={!readOnly} />
          {heading}
        </button>
      ) : (
        <div className="palette-result-main">{heading}</div>
      )}
      {variants.length > 0 && (
        <div className="palette-swatches" role="group" aria-label={`${set.name} models`}>
          {variants.map((model) => (
            <button
              key={model.file}
              type="button"
              className="palette-more-colors"
              data-omr-model={model.file}
              disabled={busy}
              aria-busy={placement.pending === model.file}
              onClick={() => place(model)}
              {...dragged(model)}
            >
              <PaletteDragSurface draggable={!readOnly} />
              {loading(model)}
            </button>
          ))}
        </div>
      )}
      {!main && <ImportOwnFile editor={editor} disabled={readOnly} />}
      {refused && (
        <p className="palette-hint library-refused" data-omr-refused={refused.file}>
          {refused.transient ? "Couldn't load" : "Not placeable"}: {refused.reason}
        </p>
      )}
    </li>
  );
}
