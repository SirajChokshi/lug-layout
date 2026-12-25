import {
  canvasKey,
  type CanvasCue,
  type EditorSnapshot,
  type IBuilderColours,
  type IPlanTrackHeights,
  type ShellMode,
} from "@brr/client";
import { BuilderKey, useBuilderKey } from "./builder-key.tsx";
import { TrackHeightKey, useTrackHeightKey } from "./track-height-key.tsx";

interface CanvasKeyProps {
  readonly snapshot: EditorSnapshot;
  readonly shellMode: ShellMode;
  readonly trackHeights: IPlanTrackHeights;
  readonly builderColours: IBuilderColours;
}

type GlyphLayer = "ink" | "paint";

function CueShape({ cue, layer }: { readonly cue: CanvasCue; readonly layer: GlyphLayer }) {
  const className = `cue-${layer}`;
  switch (cue) {
    case "end-open":
      return <path className={className} data-shape="fill" d="M4 1.5 L16 6 L4 10.5 Z" />;
    case "end-target":
      return (
        <path
          className={className}
          data-shape="fill"
          d="M1.5 1.5 L10 6 L1.5 10.5 Z M9 1.5 L17.5 6 L9 10.5 Z"
        />
      );
    case "end-joinable":
      return <circle className={className} data-shape="line" cx="10" cy="6" r="3.75" />;
    case "end-gap":
      return <path className={className} data-shape="line" d="M5.5 2 L14.5 10 M14.5 2 L5.5 10" />;
    case "edge-joined":
    case "edge-flush":
    case "edge-open":
    case "edge-mismatch":
      return <path className={className} data-shape="line" d="M2 6 H18" />;
    case "ramp-suggested":
      return (
        <path
          className={className}
          data-shape="line"
          d="M3 6 V2 H8 M12 2 H17 V6 M17 6 V10 H12 M8 10 H3 V6"
        />
      );
    default: {
      const unhandled: never = cue;
      throw new Error(`unhandled canvas cue ${String(unhandled)}`);
    }
  }
}

export function CueGlyph({ cue }: { readonly cue: CanvasCue }) {
  return (
    <svg
      className="cue-glyph"
      data-cue={cue}
      viewBox="0 0 20 12"
      width="20"
      height="12"
      aria-hidden="true"
      focusable="false"
    >
      <CueShape cue={cue} layer="ink" />
      <CueShape cue={cue} layer="paint" />
    </svg>
  );
}

export function CanvasKey({ snapshot, shellMode, trackHeights, builderColours }: CanvasKeyProps) {
  const groups = canvasKey(snapshot, shellMode);
  const heights = useTrackHeightKey(trackHeights);
  const builders = useBuilderKey(builderColours);
  if (groups.length === 0 && !heights && !builders) return null;
  return (
    <details className="canvas-key">
      <summary>Key</summary>
      {groups.map((group) => (
        <section key={group.title} className="canvas-key-group" aria-label={group.title}>
          <h2 className="canvas-key-title">{group.title}</h2>
          <ul>
            {group.entries.map((entry) => (
              <li key={entry.cue} data-cue={entry.cue}>
                <CueGlyph cue={entry.cue} />
                <span>{entry.label}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {builders && <BuilderKey view={builders} />}
      {heights && <TrackHeightKey view={heights} />}
    </details>
  );
}
