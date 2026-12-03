import type { IPlanTrackHeights, IScaleBar, ScaleBarView, TrackHeightKeyView } from "@brr/client";
import { useSyncExternalStore, type CSSProperties } from "react";

function useScaleBarView(scaleBar: IScaleBar): ScaleBarView | null {
  return useSyncExternalStore(
    (listener) => scaleBar.subscribe(listener),
    () => scaleBar.view(),
  );
}

function useTrackHeightKey(heights: IPlanTrackHeights): TrackHeightKeyView | null {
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

function TrackHeightKey({ view }: { readonly view: TrackHeightKeyView }) {
  const highestFirst = view.rows.toReversed();
  const foot = view.rampFoot;
  const highest = view.rows.at(-1);
  return (
    <section className="height-key" aria-label="Track heights" data-levels={view.rows.length}>
      <h2 className="height-key-title">Track height</h2>
      <ul className="height-key-rows">
        {highestFirst.map((row) => (
          <li key={row.plates} className="height-key-row" data-plates={row.plates}>
            <span
              className="height-key-swatch"
              aria-hidden="true"
              style={swatchStyle(row.fill, row.ink, row.inkWidthPx)}
            />
            {row.text}
          </li>
        ))}
        {foot && highest && (
          <li className="height-key-row" data-ramp="">
            <span
              className="height-key-swatch"
              aria-hidden="true"
              style={{
                background: `linear-gradient(to right, ${foot.fill}, ${highest.fill})`,
                borderTop: `${foot.inkWidthPx}px solid ${foot.ink}`,
                borderBottom: `${highest.inkWidthPx}px solid ${highest.ink}`,
              }}
            />
            Ramp, shaded as it climbs
          </li>
        )}
        <li className="height-key-row" data-ground="">
          <span className="height-key-swatch height-key-ground" aria-hidden="true">
            <span style={{ background: view.groundInk }} />
          </span>
          On the table
        </li>
        {view.supports > 0 && (
          <li className="height-key-row" data-supports={view.supports}>
            <svg
              className="height-key-swatch height-key-support"
              viewBox="0 0 28 12"
              aria-hidden="true"
            >
              <rect x="8" y="1" width="12" height="10" />
              <line x1="8" y1="1" x2="20" y2="11" />
              <line x1="8" y1="11" x2="20" y2="1" />
            </svg>
            Support under raised track
          </li>
        )}
      </ul>
    </section>
  );
}

export function PlanScaleBar({
  scaleBar,
  trackHeights,
}: {
  readonly scaleBar: IScaleBar;
  readonly trackHeights: IPlanTrackHeights;
}) {
  const view = useScaleBarView(scaleBar);
  const heights = useTrackHeightKey(trackHeights);
  if (!view) return null;
  return (
    <div className="plan-key">
      <div
        className="scale-bar"
        role="img"
        aria-label={`Scale: ${view.label}`}
        data-studs={view.studs}
        data-width-px={view.widthPx}
      >
        <span className="scale-bar-label">{view.label}</span>
        <div className="scale-bar-rule" style={{ width: `${view.widthPx}px` }} />
      </div>
      {heights && <TrackHeightKey view={heights} />}
    </div>
  );
}
