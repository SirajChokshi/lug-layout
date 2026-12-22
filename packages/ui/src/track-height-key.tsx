import type { IPlanTrackHeights, TrackHeightKeyView } from "@brr/client";
import { useSyncExternalStore, type CSSProperties } from "react";

export function useTrackHeightKey(heights: IPlanTrackHeights): TrackHeightKeyView | null {
  return useSyncExternalStore(
    (listener) => heights.subscribe(listener),
    () => heights.view(),
  );
}

function swatchStyle(fill: string, ink: string, inkWidthPx: number): CSSProperties {
  return {
    background: fill,
    borderTop: `${inkWidthPx}px solid ${ink}`,
    borderBottom: `${inkWidthPx}px solid ${ink}`,
  };
}

export function TrackHeightKey({ view }: { readonly view: TrackHeightKeyView }) {
  const highestFirst = view.rows.toReversed();
  const foot = view.rampFoot;
  const highest = view.rows.at(-1);
  return (
    <section
      className="canvas-key-group height-key"
      aria-label="Track height"
      data-levels={view.rows.length}
    >
      <h2 className="canvas-key-title">Track height</h2>
      <ul>
        {highestFirst.map((row) => (
          <li key={row.plates} data-plates={row.plates}>
            <span
              className="height-key-swatch"
              aria-hidden="true"
              style={swatchStyle(row.fill, row.ink, row.inkWidthPx)}
            />
            <span>{row.text}</span>
          </li>
        ))}
        {foot && highest && (
          <li data-ramp="">
            <span
              className="height-key-swatch"
              aria-hidden="true"
              style={{
                background: `linear-gradient(to right, ${foot.fill}, ${highest.fill})`,
                borderTop: `${foot.inkWidthPx}px solid ${foot.ink}`,
                borderBottom: `${highest.inkWidthPx}px solid ${highest.ink}`,
              }}
            />
            <span>Ramp, shaded as it climbs</span>
          </li>
        )}
        <li data-ground="">
          <span className="height-key-swatch height-key-ground" aria-hidden="true">
            <span style={{ background: view.groundInk }} />
          </span>
          <span>On the table</span>
        </li>
      </ul>
    </section>
  );
}
