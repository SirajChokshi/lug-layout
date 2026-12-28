import {
  LISTED_ROAD_ISSUES,
  roadsMeet,
  STUD_LDU,
  type CanvasCue,
  type IEditor,
  type IEditorCamera,
  type RoadIssueView,
  type RoadJoinView,
} from "@brr/client";
import { useSyncExternalStore } from "react";
import type { ShellSnapshot } from "./use-editor.ts";
import { useCanvasReveal } from "./canvas-reveal.ts";
import { CueGlyph } from "./canvas-key.tsx";
import { CrossingSummary } from "./crossing-summary.tsx";
import { InspectorSection } from "./inspector-section.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

type EdgeKind = "joined" | "flush" | "open" | "mismatch";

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

const EDGE_CUES: Readonly<Record<EdgeKind, CanvasCue>> = {
  joined: "edge-joined",
  flush: "edge-flush",
  open: "edge-open",
  mismatch: "edge-mismatch",
};

function shortName(snapshot: ShellSnapshot, item: string): string {
  const entry = snapshot.catalog.find((candidate) => candidate.id === item);
  return (entry?.shortLabel ?? entry?.label ?? item).replaceAll("_", " ");
}

function studs(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "stud" : "studs"}`;
}

function edgePlace({ side, line, from, to }: RoadIssueView): string {
  const across = Math.round(line / STUD_LDU);
  const along = Math.round((from + to) / 2 / STUD_LDU);
  return side === "minX" || side === "maxX" ? `${across}, ${along}` : `${along}, ${across}`;
}

function issueText(snapshot: ShellSnapshot, issue: RoadIssueView): string {
  const where = `${shortName(snapshot, issue.item)}, ${studs(issue.cells)}, at ${edgePlace(issue)}`;
  return issue.status === "mismatch" ? `Doesn't line up: ${where}` : `Open end: ${where}`;
}

function RoadIssues({
  camera,
  snapshot,
  issues,
  label,
}: {
  readonly camera: IEditorCamera;
  readonly snapshot: ShellSnapshot;
  readonly issues: ReadonlyArray<RoadIssueView>;
  readonly label: string;
}) {
  const revealCanvas = useCanvasReveal();
  return (
    <ol className="road-issues" aria-label={label}>
      {issues.map((issue, index) => (
        <li key={index} data-status={issue.status}>
          <CueGlyph cue={EDGE_CUES[issue.status]} />
          <span>{issueText(snapshot, issue)}</span>
          <button
            type="button"
            aria-label={`Show ${issueText(snapshot, issue)}`}
            onClick={() => {
              camera.focus(issue.frame);
              revealCanvas();
            }}
          >
            Show
          </button>
        </li>
      ))}
    </ol>
  );
}

interface RoadsPanelProps {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
}

export function RoadsPanel({ editor, snapshot }: RoadsPanelProps) {
  const editingRoad = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.editingRoad,
  );
  const { roads } = snapshot;
  if (!editingRoad || !roadsMeet(roads, snapshot.track?.crossings)) return null;
  return (
    <section
      className="roads-panel"
      aria-label="Roads"
      data-joined={roads.joinedCells}
      data-flush={roads.flushCells}
      data-open={roads.openCells}
      data-mismatched={roads.mismatchedCells}
    >
      <InspectorSection title="Roads" className="inspector" aria-label={undefined}>
        <ul className="road-key" aria-label="Road and sidewalk edges, in studs">
          {KEY.filter(({ cells }) => cells(roads) > 0).map(({ kind, label, meaning, cells }) => (
            <li key={kind} data-kind={kind} title={`${label}: ${meaning}`}>
              <CueGlyph cue={EDGE_CUES[kind]} />
              <span>{label}</span>
              <strong>{integer.format(cells(roads))}</strong>
            </li>
          ))}
        </ul>
      </InspectorSection>
    </section>
  );
}

export function RoadChecks({
  editor,
  camera,
  snapshot,
}: {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly snapshot: ShellSnapshot;
}) {
  const { roads } = snapshot;
  const revealCanvas = useCanvasReveal();
  const show = (frame: Parameters<IEditorCamera["focus"]>[0]): void => {
    camera.focus(frame);
    revealCanvas();
  };
  const crossings = snapshot.track?.crossings ?? [];
  if (!roadsMeet(roads, crossings)) return null;
  if (roads.toLookAt.length === 0 && crossings.length === 0) return null;
  const mismatches = roads.toLookAt.filter((issue) => issue.status === "mismatch");
  const openEnds = roads.toLookAt.filter((issue) => issue.status === "open");
  const more = roads.toLookAt.length === LISTED_ROAD_ISSUES ? "+" : "";
  return (
    <div className="road-checks">
      {mismatches.length > 0 && (
        <RoadIssues
          camera={camera}
          snapshot={snapshot}
          issues={mismatches}
          label="Road edges to look at"
        />
      )}
      {openEnds.length > 0 && (
        <details className="road-open-ends">
          <summary>
            {openEnds.length}
            {more} open {openEnds.length === 1 && more === "" ? "end" : "ends"}
          </summary>
          <RoadIssues camera={camera} snapshot={snapshot} issues={openEnds} label="Open ends" />
        </details>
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
                <CrossingSummary crossing={crossing} index={index} />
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
                  <button type="button" onClick={() => show(crossing.frame)}>
                    Show
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
