import {
  LEGEND_GAP_EM,
  LEGEND_PAD_EM,
  LEGEND_ROW_EM,
  LEGEND_SWATCH_HEIGHT_EM,
  LEGEND_SWATCH_WIDTH_EM,
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  TEXT_ALONG_OFFSET,
  TEXT_LINE_HEIGHT_EM,
  TEXT_PROJECTION_FLOATS,
  TEXT_UP_OFFSET,
  legendBox,
  type INoteEditSession,
} from "@brr/client";
import type { LegendNoteV2 } from "@brr/schema/world";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { KeptPoints } from "./kept-points.ts";

const FONT_UNITS = 100;
const MIN_TEXT_PX = 3;

function screenX(points: Float64Array, at: number, width: number): number {
  return (((points[at + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width;
}

function screenY(points: Float64Array, at: number, height: number): number {
  return ((1 - (points[at + PROJECTED_NDC_Y] ?? 0)) / 2) * height;
}

function placeTexts(
  notes: INoteEditSession,
  layer: SVGSVGElement,
  count: number,
  points: Float64Array,
  matrix: DOMMatrix,
  kept: KeptPoints,
): void {
  notes.projectTexts(points);
  notes.projectLegends(points, notes.texts().length * TEXT_PROJECTION_FLOATS);
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  kept.resize(width, height);
  for (let i = 0; i < count; i++) {
    const node = layer.children[i];
    const at = i * TEXT_PROJECTION_FLOATS;
    if (!(node instanceof SVGGElement)) continue;
    if (!kept.moved(i, node, points, at, at + TEXT_PROJECTION_FLOATS)) continue;
    if (node.transform.baseVal.numberOfItems === 0) continue;
    const x = screenX(points, at, width);
    const y = screenY(points, at, height);
    const upX = screenX(points, at + TEXT_UP_OFFSET, width) - x;
    const upY = screenY(points, at + TEXT_UP_OFFSET, height) - y;
    const shown = points[at + PROJECTED_IN_VIEW] === 1 && Math.hypot(upX, upY) >= MIN_TEXT_PX;
    if ((node.getAttribute("visibility") === "visible") !== shown) {
      node.setAttribute("visibility", shown ? "visible" : "hidden");
    }
    if (!shown) continue;
    matrix.a = (screenX(points, at + TEXT_ALONG_OFFSET, width) - x) / FONT_UNITS;
    matrix.b = (screenY(points, at + TEXT_ALONG_OFFSET, height) - y) / FONT_UNITS;
    matrix.c = -upX / FONT_UNITS;
    matrix.d = -upY / FONT_UNITS;
    matrix.e = x;
    matrix.f = y;
    node.transform.baseVal.getItem(0).setMatrix(matrix);
  }
}

function LegendBody({ note }: { readonly note: LegendNoteV2 }) {
  const box = legendBox(note);
  const pad = LEGEND_PAD_EM * FONT_UNITS;
  const row = LEGEND_ROW_EM * FONT_UNITS;
  const swatchWidth = LEGEND_SWATCH_WIDTH_EM * FONT_UNITS;
  const swatchHeight = LEGEND_SWATCH_HEIGHT_EM * FONT_UNITS;
  const labelX = pad + swatchWidth + LEGEND_GAP_EM * FONT_UNITS;
  return (
    <>
      <rect
        className="note-legend-card"
        x={0}
        y={0}
        width={box.widthEm * FONT_UNITS}
        height={box.heightEm * FONT_UNITS}
        rx={pad / 2}
      />
      {note.title !== undefined && (
        <text className="note-legend-title" x={pad} y={pad + row / 2} dominantBaseline="central">
          {note.title}
        </text>
      )}
      {note.entries.map((entry, i) => {
        const middle = pad + (box.titleRows + i + 0.5) * row;
        return (
          <g key={i}>
            <rect
              className="note-legend-swatch"
              x={pad}
              y={middle - swatchHeight / 2}
              width={swatchWidth}
              height={swatchHeight}
              fill={entry.color}
            />
            <text className="note-legend-label" x={labelX} y={middle} dominantBaseline="central">
              {entry.label}
            </text>
          </g>
        );
      })}
    </>
  );
}

export function NoteTexts({ notes }: { readonly notes: INoteEditSession }) {
  useSyncExternalStore(
    (listener) => notes.subscribe(listener),
    () => notes.version(),
  );
  const views = notes.texts();
  const legends = notes.legends();
  const count = views.length + legends.length;
  const layerRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || count === 0) return;
    const points = new Float64Array(count * TEXT_PROJECTION_FLOATS);
    const matrix = layer.createSVGMatrix();
    const kept = new KeptPoints(points.length);
    let frame = 0;
    const tick = (): void => {
      placeTexts(notes, layer, count, points, matrix, kept);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [notes, count]);
  return (
    <svg className="note-texts" ref={layerRef} aria-hidden="true">
      {views.map(({ id, note }) => {
        const lines = note.text.split("\n");
        const middle = (lines.length - 1) / 2;
        return (
          <g key={id} data-note={id} transform="matrix(1 0 0 1 0 0)" visibility="hidden">
            <text
              className="note-text"
              fontSize={FONT_UNITS}
              textAnchor="middle"
              dominantBaseline="central"
              fill={note.color}
            >
              {lines.map((line, i) => (
                <tspan key={i} x={0} y={(i - middle) * TEXT_LINE_HEIGHT_EM * FONT_UNITS}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        );
      })}
      {legends.map(({ id, note }) => (
        <g
          key={id}
          className="note-legend"
          data-note={id}
          fontSize={FONT_UNITS}
          transform="matrix(1 0 0 1 0 0)"
          visibility="hidden"
        >
          <LegendBody note={note} />
        </g>
      ))}
    </svg>
  );
}
