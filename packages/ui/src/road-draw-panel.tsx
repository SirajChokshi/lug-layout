import type {
  EditorSnapshot,
  IEditor,
  RoadKitView,
  RoadShape,
  RoadStrandedTile,
  RoadStrokeView,
  RoadTileIssue,
} from "@brr/client";
import { FirstChord } from "./keys.tsx";

const SHAPES: ReadonlyArray<RoadShape> = ["straight", "curve", "t-junction", "crossroads"];

export function shapeName(shape: RoadShape): string {
  switch (shape) {
    case "dead-end":
      return "dead end";
    case "straight":
      return "straight";
    case "curve":
      return "curve";
    case "t-junction":
      return "T-junction";
    case "crossroads":
      return "crossroads";
    default: {
      const unhandled: never = shape;
      throw new Error(`unhandled road shape ${String(unhandled)}`);
    }
  }
}

function issueText(issue: RoadTileIssue): string {
  const where = `${issue.x}, ${issue.z}`;
  switch (issue.problem) {
    case "no-piece":
      return `${where}: no ${issue.shape ? shapeName(issue.shape) : "piece"} in kit`;
    case "other-family":
      return `${where}: ${issue.blocker ?? "other road"} not in kit`;
    case "mismatch":
      return `${where}: edges don't match`;
    case "overlap":
      return `${where}: overlaps ${issue.blocker ?? "a plate"}`;
    case "locked":
      return `${where}: locked layer`;
    default: {
      const unhandled: never = issue.problem;
      throw new Error(`unhandled road problem ${String(unhandled)}`);
    }
  }
}

function strandedText(tile: RoadStrandedTile): string {
  const kept = `${tile.x}, ${tile.z}: ${shapeName(tile.junction)} kept`;
  return tile.remaining ? `${kept} (no smaller piece)` : kept;
}

function strokeText(stroke: RoadStrokeView): string {
  const parts: string[] = [];
  if (stroke.removed > 0) parts.push(`${stroke.removed} erased`);
  if (stroke.refilled > 0) parts.push(`${stroke.refilled} restored`);
  if (stroke.stranded.length > 0) parts.push(`${stroke.stranded.length} kept`);
  if (stroke.laid > 0) parts.push(`${stroke.laid} new`);
  if (stroke.replaced > 0) {
    parts.push(`${stroke.replaced} ${stroke.erasing ? "downgraded" : "upgraded"}`);
  }
  if (stroke.overGround > 0) parts.push(`${stroke.overGround} over ground`);
  if (stroke.kept > 0) parts.push(`${stroke.kept} unchanged`);
  const changes = parts.length > 0 ? parts.join(", ") : "no change";
  return `${stroke.tiles} ${stroke.tiles === 1 ? "tile" : "tiles"}: ${changes}`;
}

function itemShortName(item: string): string {
  return item.replace(/^[a-z]+:/u, "").replace(/@\d+$/u, "");
}

interface KitsProps {
  readonly editor: IEditor;
  readonly snapshot: Pick<
    EditorSnapshot,
    "mode" | "roadKit" | "readOnly" | "snapRoads" | "showJoins"
  >;
  readonly kits: ReadonlyArray<RoadKitView>;
}

export function RoadKitList({ editor, snapshot, kits }: KitsProps) {
  const drawing = snapshot.mode === "road";
  return (
    <div className="road-kits" data-road-kits={kits.length}>
      <button
        type="button"
        className="palette-primary"
        data-action="draw-road"
        aria-pressed={drawing}
        disabled={snapshot.roadKit === null || snapshot.readOnly}
        onClick={() => editor.chooseItem(drawing ? null : snapshot.roadKit)}
      >
        {drawing ? "Drawing road" : "Draw road"} <FirstChord id="draw-road" />
      </button>
      <label className="palette-toggle">
        <input
          type="checkbox"
          checked={snapshot.snapRoads}
          onChange={(event) => editor.setSnapRoads(event.target.checked)}
        />
        Snap road pieces
      </label>
      <label className="palette-toggle">
        <input
          type="checkbox"
          checked={snapshot.showJoins}
          onChange={(event) => editor.setShowJoins(event.target.checked)}
        />
        Show road joins
      </label>
      <ul className="road-kit-list">
        {kits.map((kit) => (
          <li key={kit.id}>
            <button
              type="button"
              className="road-kit"
              data-kit={kit.id}
              aria-pressed={snapshot.roadKit === kit.id && drawing}
              disabled={snapshot.readOnly}
              onClick={() => editor.chooseItem(kit.id)}
            >
              <span className="road-kit-name">{kit.label}</span>
              <span
                className="road-kit-meta"
                title={kit.pieces.map((piece) => itemShortName(piece.item)).join(", ")}
              >
                {kit.tileStuds}×{kit.tileStuds}
              </span>
              <span className="road-kit-shapes">
                {SHAPES.map((shape) => (
                  <span
                    key={shape}
                    className={kit.shapes.includes(shape) ? "road-shape has" : "road-shape missing"}
                  >
                    {shapeName(shape)}
                  </span>
                ))}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function releaseText(snapshot: EditorSnapshot): string {
  const last = snapshot.lastRoadStroke;
  if (!last) return "–";
  const red = last.stroke.issues.length;
  return last.result === "laid"
    ? strokeText(last.stroke)
    : `refused: ${red} red ${red === 1 ? "tile" : "tiles"}`;
}

export function RoadDrawPanel({
  editor,
  snapshot,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
}) {
  if (snapshot.mode !== "road") return null;
  const stroke = snapshot.roadStroke;
  const kit = snapshot.roadKits.find((k) => k.id === snapshot.roadKit);
  const last = snapshot.lastRoadStroke;
  const issues = stroke?.issues.length
    ? stroke.issues
    : last?.result === "refused"
      ? last.stroke.issues
      : [];
  const stranded = stroke?.stranded.length ? stroke.stranded : (last?.stroke.stranded ?? []);
  return (
    <section
      className="inspector road-draw-panel"
      aria-label="Road drawing"
      data-road-tiles={stroke?.tiles ?? 0}
      data-road-laid={stroke?.laid ?? 0}
      data-road-replaced={stroke?.replaced ?? 0}
      data-road-issues={stroke?.issues.length ?? 0}
      data-road-last={last?.result ?? ""}
    >
      <h2>Draw road</h2>
      <div className="road-draw-modes" role="group" aria-label="Road tool">
        <button
          type="button"
          data-action="road-draw-mode"
          aria-pressed={!snapshot.roadErase}
          onClick={() => editor.setRoadErase(false)}
        >
          Draw
        </button>
        <button
          type="button"
          data-action="road-erase-mode"
          aria-pressed={snapshot.roadErase}
          onClick={() => editor.setRoadErase(true)}
        >
          Erase
        </button>
      </div>
      <dl>
        <div>
          <dt>Kit</dt>
          <dd>{kit ? kit.label : "none"}</dd>
        </div>
        <div>
          <dt>Preview</dt>
          <dd>{stroke ? strokeText(stroke) : "–"}</dd>
        </div>
        <div>
          <dt>Last release</dt>
          <dd>{releaseText(snapshot)}</dd>
        </div>
      </dl>
      {stranded.length > 0 && (
        <ul className="road-issues" data-road-stranded={stranded.length}>
          {stranded.map((tile) => (
            <li key={`${tile.x},${tile.z}`} className="open">
              {strandedText(tile)}
            </li>
          ))}
        </ul>
      )}
      {issues.length > 0 && (
        <ul className="road-issues">
          {issues.map((issue) => (
            <li key={`${issue.x},${issue.z}`} className="mismatch">
              {issueText(issue)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
