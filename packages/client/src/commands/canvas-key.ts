import type { EditorMode } from "../edit/editor.ts";
import type { ShellMode } from "./shell-mode.ts";

export type CanvasCue =
  | "end-open"
  | "end-target"
  | "end-joinable"
  | "end-gap"
  | "edge-joined"
  | "edge-flush"
  | "edge-open"
  | "edge-mismatch"
  | "ramp-suggested";

export interface CanvasKeyEntry {
  readonly cue: CanvasCue;
  readonly label: string;
}

export interface CanvasKeyGroup {
  readonly title: string;
  readonly entries: ReadonlyArray<CanvasKeyEntry>;
}

export interface CanvasKeySource {
  readonly mode: EditorMode;
  readonly showJoins: boolean;
  readonly roads: {
    readonly joinedCells: number;
    readonly flushCells: number;
    readonly openCells: number;
    readonly mismatchedCells: number;
  };
  readonly track: {
    readonly openEnds: number;
    readonly gaps: { readonly length: number };
    readonly held: object | null;
    readonly crossings: ReadonlyArray<{ readonly suggested: number }>;
  } | null;
  readonly hover: { readonly placement: { readonly trackJoins: number } | null } | null;
}

const CUE_LABELS: Readonly<Record<CanvasCue, string>> = {
  "end-open": "Open end",
  "end-target": "The end you're extending",
  "end-joinable": "An end you can join",
  "end-gap": "Ends that don't meet",
  "edge-joined": "Joined",
  "edge-flush": "Flush against a piece, no road through",
  "edge-open": "Open, nothing joined",
  "edge-mismatch": "Doesn't match its neighbour",
  "ramp-suggested": "Suggested ramp corner, not built yet",
};

const MODEL_JOIN: CanvasKeyEntry = { cue: "end-target", label: "The end your model joins" };

const MODEL_JOIN_LABELS: Readonly<Record<CanvasCue, string>> = {
  ...CUE_LABELS,
  "end-target": MODEL_JOIN.label,
};

function entries(
  cues: ReadonlyArray<CanvasCue | false>,
  labels: Readonly<Record<CanvasCue, string>> = CUE_LABELS,
): ReadonlyArray<CanvasKeyEntry> {
  return cues
    .filter((cue): cue is CanvasCue => cue !== false)
    .map((cue) => ({ cue, label: labels[cue] }));
}

export function heldModelJoin(source: CanvasKeySource): CanvasKeyEntry | null {
  const { track } = source;
  if (!track || track.openEnds === 0 || track.held !== null || source.mode !== "place") {
    return null;
  }
  return (source.hover?.placement?.trackJoins ?? 0) > 0 ? MODEL_JOIN : null;
}

function trackEnds(source: CanvasKeySource): CanvasKeyGroup | null {
  const { track } = source;
  if (!track || track.openEnds === 0) return null;
  const laying = source.mode === "track" || track.held !== null;
  const modelJoins = heldModelJoin(source) !== null;
  return {
    title: "Track ends",
    entries: entries(
      [
        "end-open",
        (laying || modelJoins) && "end-target",
        laying && "end-joinable",
        (laying || track.gaps.length > 0) && "end-gap",
      ],
      modelJoins ? MODEL_JOIN_LABELS : CUE_LABELS,
    ),
  };
}

export function roadsMeet(
  roads: { readonly joinedCells: number; readonly mismatchedCells: number },
  crossed: { readonly length: number } | undefined,
): boolean {
  return roads.joinedCells + roads.mismatchedCells + (crossed?.length ?? 0) > 0;
}

function edges(source: CanvasKeySource, shellMode: ShellMode): CanvasKeyGroup | null {
  if (!source.showJoins || shellMode === "play") return null;
  if (!roadsMeet(source.roads, source.track?.crossings)) return null;
  const { joinedCells, flushCells, openCells, mismatchedCells } = source.roads;
  const shown = entries([
    joinedCells > 0 && "edge-joined",
    flushCells > 0 && "edge-flush",
    openCells > 0 && "edge-open",
    mismatchedCells > 0 && "edge-mismatch",
  ]);
  return shown.length === 0 ? null : { title: "Edges", entries: shown };
}

function crossings(source: CanvasKeySource, shellMode: ShellMode): CanvasKeyGroup | null {
  if (shellMode === "play") return null;
  const suggested = source.track?.crossings.some((crossing) => crossing.suggested > 0) ?? false;
  return suggested ? { title: "Level crossings", entries: entries(["ramp-suggested"]) } : null;
}

export function canvasKey(
  source: CanvasKeySource,
  shellMode: ShellMode,
): ReadonlyArray<CanvasKeyGroup> {
  return [trackEnds(source), edges(source, shellMode), crossings(source, shellMode)].filter(
    (group): group is CanvasKeyGroup => group !== null,
  );
}
