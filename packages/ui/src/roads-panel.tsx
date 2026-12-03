import {
  MARKER_COLORS,
  type CrossingView,
  type EditorSnapshot,
  type IEditor,
  type IEditorCamera,
  type RoadIssueView,
  type RoadJoinView,
} from "@brr/client";
import { shortcutText } from "./keys.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const HEX_DIGITS = 6;
const HEX_RADIX = 16;

type EdgeKind = "joined" | "flush" | "open" | "mismatch" | "ramp";

interface KeyEntry {
  readonly kind: EdgeKind;
  readonly label: string;
  readonly meaning: string;
  readonly cells: (roads: RoadJoinView) => number;
}

const KEY: ReadonlyArray<KeyEntry> = [
  {
    kind: "joined",
    label: "Joined",
    meaning: "the road or sidewalk carries on into the piece beside it",
    cells: (roads) => roads.joinedCells,
  },
  {
    kind: "flush",
    label: "Flush",
    meaning:
      "another piece stands beside it but doesn't carry the road on: a curb, a step or a dead end",
    cells: (roads) => roads.flushCells,
  },
  {
    kind: "open",
    label: "Open",
    meaning: "nothing stands beside it yet",
    cells: (roads) => roads.openCells,
  },
  {
    kind: "mismatch",
    label: "Doesn't line up",
    meaning: "the piece beside it has another width, lanes or curb at the seam",
    cells: (roads) => roads.mismatchedCells,
  },
];

function swatch(kind: EdgeKind): string {
  return `#${MARKER_COLORS[kind].toString(HEX_RADIX).padStart(HEX_DIGITS, "0")}`;
}

function shortName(snapshot: EditorSnapshot, item: string): string {
  const entry = snapshot.catalog.find((candidate) => candidate.id === item);
  return (entry?.shortLabel ?? entry?.label ?? item).replaceAll("_", " ");
}

function studs(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "stud" : "studs"}`;
}

function issueText(snapshot: EditorSnapshot, issue: RoadIssueView): string {
  const where = `${shortName(snapshot, issue.item)}, ${studs(issue.cells)}`;
  return issue.status === "mismatch" ? `Doesn't line up: ${where}` : `Open end: ${where}`;
}

function rampsText(crossing: CrossingView): string {
  const parts = crossing.ramps.map((ramp) => `${ramp.part} ${ramp.title}`).join(", ");
  if (crossing.suggested === 0 && crossing.placed === 0) {
    return "No ramp part fits flush here: a ramp has to reach the rail top, sit against the track and grip a road stud.";
  }
  if (crossing.suggested === 0) return `Ramps: all ${integer.format(crossing.placed)} placed.`;
  const placed = crossing.placed > 0 ? `${integer.format(crossing.placed)} placed, ` : "";
  return `Ramps: ${placed}${integer.format(crossing.suggested)} more suggested (${parts}), outlined on the table.`;
}

function crossingText(crossing: CrossingView, index: number): string {
  const pieces = `${integer.format(crossing.tracks)} track ${crossing.tracks === 1 ? "piece" : "pieces"}`;
  return `Crossing ${index + 1}: ${pieces} over ${studs(crossing.roadwayCells)} of road. ${rampsText(crossing)}`;
}

interface RoadsPanelProps {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly snapshot: EditorSnapshot;
}

export function RoadsPanel({ editor, camera, snapshot }: RoadsPanelProps) {
  const { roads, showJoins } = snapshot;
  if (roads.placements === 0) return null;
  const crossings = snapshot.track?.crossings ?? [];
  return (
    <section
      className="inspector roads-panel"
      aria-label="Roads"
      data-joined={roads.joinedCells}
      data-flush={roads.flushCells}
      data-open={roads.openCells}
      data-mismatched={roads.mismatchedCells}
    >
      <h2>Roads</h2>
      <ul className="road-key" aria-label="Road and sidewalk edges, in studs">
        {KEY.map(({ kind, label, meaning, cells }) => (
          <li key={kind} data-kind={kind} title={`${label}: ${meaning}`}>
            <span className="road-swatch" style={{ background: swatch(kind) }} aria-hidden="true" />
            <span>{label}</span>
            <strong>{integer.format(cells(roads))}</strong>
          </li>
        ))}
      </ul>
      <label className="road-joins-toggle">
        <input
          type="checkbox"
          checked={showJoins}
          onChange={(event) => editor.setShowJoins(event.target.checked)}
        />
        Show edges on the table <kbd>{shortcutText("toggle-joins")}</kbd>
      </label>
      {roads.toLookAt.length > 0 && (
        <ol className="road-issues" aria-label="Road edges to look at">
          {roads.toLookAt.map((issue) => (
            <li
              key={`${issue.item}-${issue.side}-${issue.line}-${issue.from}`}
              data-status={issue.status}
            >
              <span
                className="road-swatch"
                style={{ background: swatch(issue.status) }}
                aria-hidden="true"
              />
              <span>{issueText(snapshot, issue)}</span>
              <button type="button" onClick={() => camera.focus(issue.frame)}>
                Show
              </button>
            </li>
          ))}
        </ol>
      )}
      {crossings.length > 0 && (
        <div className="road-crossings">
          <h3>Level crossings</h3>
          <ol aria-label="Level crossings">
            {crossings.map((crossing, index) => (
              <li
                key={`${index}-${crossing.roadwayCells}`}
                data-suggested={crossing.suggested}
                data-placed={crossing.placed}
              >
                <p>{crossingText(crossing, index)}</p>
                <div className="road-crossing-actions">
                  {crossing.suggested > 0 && (
                    <button
                      type="button"
                      disabled={snapshot.readOnly}
                      onClick={(event) => void editor.placeCrossingRamps(index, event.timeStamp)}
                    >
                      {`Place ${integer.format(crossing.suggested)} ${crossing.suggested === 1 ? "ramp" : "ramps"}`}
                    </button>
                  )}
                  <button type="button" onClick={() => camera.focus(crossing.frame)}>
                    Show
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
