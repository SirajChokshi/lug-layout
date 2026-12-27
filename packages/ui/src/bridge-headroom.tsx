import type { HeadroomRow, HeadroomView, PlacementKey } from "@brr/client";

function Rows({
  rows,
  onShow,
}: {
  readonly rows: ReadonlyArray<HeadroomRow>;
  readonly onShow: (placements: ReadonlyArray<PlacementKey>) => void;
}) {
  return (
    <ul className="plan-issues">
      {rows.map((row, index) => (
        <li key={index} data-headroom-low={row.low ? "true" : "false"}>
          <button
            type="button"
            className="plan-issue"
            title="Select and frame"
            onClick={() => onShow(row.placements)}
          >
            {row.text}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function BridgeHeadroom({
  view,
  onShow,
}: {
  readonly view: HeadroomView | null;
  readonly onShow: (placements: ReadonlyArray<PlacementKey>) => void;
}) {
  if (view === null) return null;
  const crossings = view.rows.filter((row) => row.crossing);
  const open = view.rows.filter((row) => !row.crossing);
  return (
    <div data-bridge-headroom="">
      <p className="plan-note">{view.summary}</p>
      {view.notes.map((note) => (
        <p className="plan-note" key={note}>
          {note}
        </p>
      ))}
      {crossings.length > 0 && <Rows rows={crossings} onShow={onShow} />}
      {open.length > 0 && (
        <details>
          <summary>
            {open.length} raised {open.length === 1 ? "section" : "sections"} with no crossing found
          </summary>
          <Rows rows={open} onShow={onShow} />
        </details>
      )}
    </div>
  );
}
