import type {
  EditorSnapshot,
  IEditor,
  IPaletteThumbnails,
  IPanelLayout,
  IPlanService,
  LatencySample,
  MeshCounts,
  MeshProgress,
  RoadIssueView,
  RollingDiagnosticsPanel,
  UndrawnPart,
} from "@brr/client";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { degrees, type PanelProps } from "./editor-panels.tsx";
import { ImportPipelineRows } from "./import-report.tsx";
import { TrackPanel } from "./track-panel.tsx";
import { isCompactLayout } from "./use-compact-layout.ts";
import { useFrameStats, useRefusedClicks } from "./use-editor.ts";
import { useActivePlan } from "./use-plan-version.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const KB = 1024;
const MB = KB * KB;

function storedSize(bytes: number): string {
  return bytes < MB
    ? `${integer.format(Math.ceil(bytes / KB))} KB`
    : `${integer.format(bytes / MB)} MB`;
}

function importCompactionText(compaction: EditorSnapshot["importCompaction"]): string {
  switch (compaction.status) {
    case "waiting":
      return "waits for the world to open";
    case "running":
      return "checking";
    case "failed":
      return `stopped: ${compaction.reason}`;
    case "done": {
      const took = `${integer.format(compaction.workMs)} ms of work over ${integer.format(compaction.ms)} ms`;
      const mismatched =
        compaction.mismatched === 0
          ? ""
          : `; ${integer.format(compaction.mismatched)} left as stored, their bytes don't match their hash`;
      if (compaction.compacted === 0) return `none needed, checked with ${took}${mismatched}`;
      return `${integer.format(compaction.compacted)}, ${storedSize(compaction.freedBytes)} of archive copies freed with ${took}${mismatched}`;
    }
    default: {
      const unhandled: never = compaction;
      return unhandled;
    }
  }
}

function connectorGapsText(snapshot: EditorSnapshot): string {
  if (snapshot.mode !== "place") return "–";
  const gaps = snapshot.connectorGaps;
  if (gaps.length === 0) return "every part has one";
  return `${gaps.length} parts have none: ${gaps.map((gap) => `${gap.partId} (${gap.reason})`).join("; ")}`;
}

function unverifiedTrackText(snapshot: EditorSnapshot): string {
  const tools = snapshot.trackTools
    .filter((tool) => tool.status === "unverified")
    .map((tool) => itemLabel(snapshot, tool.item));
  const pieces = snapshot.catalog
    .filter((item) => item.unverified === true)
    .map((item) => item.label);
  return [...tools, ...pieces].join(", ") || "none";
}

function countText(count: number, label: string): string {
  return count > 0 ? `, ${integer.format(count)} ${label}` : "";
}

function meshCountsText(counts: MeshCounts, meshes: string, unloaded: string): string {
  const note = counts.loaded < counts.wanted ? ` (${unloaded})` : "";
  return `${integer.format(counts.loaded)} of ${integer.format(counts.wanted)} ${meshes}loaded${countText(counts.failed, "failed")}${countText(counts.absent, "absent")}${note}`;
}

function partMeshesText(meshes: MeshProgress): string {
  return [
    meshCountsText(
      meshes.detailedPartMeshes,
      "detailed-level meshes ",
      "parts without one aren't drawn",
    ),
    meshCountsText(
      meshes.farPartMeshes,
      "far-level meshes ",
      "detailed-level meshes are drawn instead",
    ),
  ].join(", ");
}

function undrawnReasonText(reason: UndrawnPart["reason"]): string {
  switch (reason) {
    case "absent":
      return "the bundle has no mesh for it";
    case "failed":
      return "its mesh failed to load";
    default: {
      const unhandled: never = reason;
      throw new Error(`unhandled undrawn reason ${String(unhandled)}`);
    }
  }
}

function undrawnPartsText(parts: ReadonlyArray<UndrawnPart>): string {
  if (parts.length === 0) return "none";
  return parts
    .map(({ part, reason }) => `${part.replace(/^[a-z]+:/u, "")} (${undrawnReasonText(reason)})`)
    .join(", ");
}

function undrawnGlance(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "part" : "parts"} not drawn`;
}

function itemLabel(snapshot: EditorSnapshot, id: string | null): string {
  if (id === null) return "none";
  return snapshot.catalog.find((item) => item.id === id)?.label ?? id;
}

function issueText(issue: RoadIssueView): string {
  const axis = issue.side === "minX" || issue.side === "maxX" ? "x" : "z";
  const along = axis === "x" ? "z" : "x";
  return `${issue.item.replace(/^[a-z]+:/u, "")} ${issue.side} edge at ${axis} = ${issue.line}, ${along} ${issue.from}…${issue.to}, top ${issue.topLdu} LDU`;
}

function RoadJoins({ editor, snapshot }: Pick<PanelProps, "editor" | "snapshot">) {
  const { roads } = snapshot;
  const refusedClicks = useRefusedClicks(editor);
  const lastRefusal = editor.lastRefusal;
  return (
    <details className="stats-section road-joins" aria-label="Road joins">
      <summary>
        <h3>Road joins</h3>
        <span className="road-joins-summary">
          {roads.joinedCells} joined · {roads.openCells} open · {roads.mismatchedCells} mismatched
        </span>
      </summary>
      <dl>
        <div>
          <dt>Road pieces</dt>
          <dd>{roads.placements}</dd>
        </div>
        <div>
          <dt>Last join check</dt>
          <dd data-road="check-ms">{roads.checkMs.toFixed(1)} ms</dd>
        </div>
        <div>
          <dt>Joined edge cells</dt>
          <dd data-road="joined">{roads.joinedCells}</dd>
        </div>
        <div>
          <dt>Open road edge cells</dt>
          <dd data-road="open">{roads.openCells}</dd>
        </div>
        <div>
          <dt>Mismatched edge cells</dt>
          <dd data-road="mismatch">{roads.mismatchedCells}</dd>
        </div>
        <div>
          <dt>Overlapping pieces</dt>
          <dd data-road="overlap">{roads.overlaps}</dd>
        </div>
        <div>
          <dt>Refused clicks</dt>
          <dd data-road="refused">
            {refusedClicks}
            {lastRefusal &&
              ` (last: ${lastRefusal.item.replace(/^[a-z]+:/u, "")} at ${lastRefusal.x}, ${lastRefusal.z}, ${lastRefusal.mismatchedCells} mismatched, ${lastRefusal.overlappingCells} overlapping)`}
          </dd>
        </div>
      </dl>
      {roads.issues.length > 0 && (
        <ul className="road-issues">
          {roads.issues.map((issue) => (
            <li
              key={`${issue.item}-${issue.side}-${issue.line}-${issue.from}`}
              className={issue.status}
            >
              {issue.status === "open" ? "Open: " : "Mismatch: "}
              {issueText(issue)}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function GoTo({ editor }: { readonly editor: IEditor }) {
  const [x, setX] = useState("0");
  const [z, setZ] = useState("0");
  const [distance, setDistance] = useState("");
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (distance !== "") editor.setViewDistance(Number(distance));
    editor.goTo(Number(x), Number(z));
  };
  return (
    <form className="go-to" onSubmit={onSubmit}>
      <input
        type="number"
        step={20}
        value={x}
        aria-label="Go to x (LDU)"
        onChange={(event) => setX(event.currentTarget.value)}
      />
      <input
        type="number"
        step={20}
        value={z}
        aria-label="Go to z (LDU)"
        onChange={(event) => setZ(event.currentTarget.value)}
      />
      <input
        type="number"
        step={20}
        min={0}
        value={distance}
        aria-label="Camera distance (LDU)"
        placeholder="distance"
        onChange={(event) => setDistance(event.currentTarget.value)}
      />
      <button type="submit">Go to x, z</button>
    </form>
  );
}

type RollingDiagnosticsState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly panel: RollingDiagnosticsPanel | null }
  | { readonly kind: "failed"; readonly message: string };

function RollingDiagnostics({ editor, item }: { readonly editor: IEditor; readonly item: string }) {
  const [state, setState] = useState<RollingDiagnosticsState>({ kind: "idle" });
  const load = (): void => {
    setState({ kind: "loading" });
    editor.rollingDiagnostics(item).then(
      (panel) => setState({ kind: "loaded", panel }),
      (error: unknown) =>
        setState({
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        }),
    );
  };
  switch (state.kind) {
    case "idle":
      return (
        <button type="button" className="rolling-diagnostics-load" onClick={load}>
          Show unread rolling bands
        </button>
      );
    case "loading":
      return <p>Loading unread rolling bands…</p>;
    case "failed":
      return <p role="alert">Unread rolling bands failed to load: {state.message}</p>;
    case "loaded": {
      const parts = state.panel?.parts ?? [];
      if (parts.length === 0) return <p>No part of this model serves unread rolling bands.</p>;
      return (
        <div className="rolling-diagnostics" aria-label="Unread rolling bands">
          {parts.map((part) => (
            <div key={part.partId} className="rolling-diagnostics-part">
              <p>{part.message}</p>
              {part.rows.length > 0 && (
                <ol>
                  {part.rows.map((row, index) => (
                    <li key={index} title={row.exact}>
                      <strong>{row.reason}</strong>: {row.identified}
                      <br />
                      raw {row.raw}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </div>
      );
    }
    default: {
      const unhandled: never = state;
      throw new Error(`unhandled rolling diagnostics state ${JSON.stringify(unhandled)}`);
    }
  }
}

function SelectionRollingBands({ editor, snapshot }: PanelProps) {
  const { selection } = snapshot;
  if (!selection || selection.members.length !== 1 || selection.primary.kind === "track") {
    return null;
  }
  const { item } = selection.primary;
  return (
    <section className="stats-section" aria-label="Selection rolling bands">
      <h3>Rolling bands of {itemLabel(snapshot, item)}</h3>
      <RollingDiagnostics key={item} editor={editor} item={item} />
    </section>
  );
}

function snapText(snapshot: EditorSnapshot): string {
  const { snap } = snapshot;
  if (!snap) return "none";
  switch (snap.state) {
    case "snapped":
      return snap.joinedRoadCells > 0
        ? `snapped, lanes join on ${snap.joinedRoadCells} of ${snap.joinedCells} edge cells`
        : `snapped beside a sidewalk, ${snap.metCells} edge cells meet`;
    case "free":
      if (snap.joinedCells > 0) return `exact here, ${snap.joinedCells} edge cells join`;
      return snap.metCells > 0
        ? `exact here, ${snap.metCells} edge cells meet`
        : "free, touches no road";
    case "refused":
      return `click refused: ${snap.overlappingCells} road cells would lie in placed road at the same height`;
    case "mismatched":
      return `${snap.mismatchedCells} edge cells would mismatch; the plan reports them`;
    default: {
      const unhandled: never = snap.state;
      throw new Error(`unhandled snap state ${String(unhandled)}`);
    }
  }
}

function latencyText(sample: LatencySample | null, snapshot: EditorSnapshot): string {
  if (!sample) return "none yet";
  const action = sample.step === "do" ? sample.action : `${sample.step} ${sample.action}`;
  return `${sample.ms.toFixed(1)} ms (${action} ${itemLabel(snapshot, sample.item)}, ${degrees(sample.rot)})`;
}

function rebuildText(sample: LatencySample | null): string {
  if (!sample) return "none yet";
  return `${sample.rebuiltChunks} chunks, ${integer.format(sample.rebuiltInstances)} parts, ${integer.format(sample.rebuiltStuds)} studs`;
}

function splitText(sample: LatencySample | null): string {
  if (!sample) return "none yet";
  return `${sample.rebuildMs.toFixed(1)} ms rebuild, ${sample.queueMs.toFixed(1)} ms to the frame, ${sample.submitMs.toFixed(1)} ms submit, ${sample.gpuWaitMs.toFixed(1)} ms GPU wait`;
}

function undrawnPreviewsText(snapshot: EditorSnapshot, failed: ReadonlySet<string>): string {
  if (failed.size === 0) return "none";
  const labels = [...failed].map((id) => itemLabel(snapshot, id));
  return `${integer.format(failed.size)}: ${labels.join("; ")}`;
}

export function EditorHud({
  editor,
  snapshot,
  panels,
  plans,
  thumbnails,
}: PanelProps & {
  readonly panels: IPanelLayout;
  readonly plans: IPlanService;
  readonly thumbnails: IPaletteThumbnails;
}) {
  const [open, setOpen] = useState(() => !isCompactLayout() && panels.snapshot().stats);
  const plan = useActivePlan(plans);
  const stats = useFrameStats(editor);
  useRefusedClicks(editor);
  const previews = useSyncExternalStore(
    (listener) => thumbnails.subscribe(listener),
    () => thumbnails.snapshot(),
  );
  const { backend } = snapshot;
  const glance = [
    ...(stats ? [`${stats.fps.toFixed(0)} fps`] : []),
    `${integer.format(snapshot.placements)} placed`,
  ].join(" · ");
  const rows: Array<readonly [string, string]> = [];
  if (backend) {
    rows.push(
      [
        "API",
        backend.activeApi === backend.requestedApi
          ? backend.activeApi
          : `${backend.activeApi} (asked ${backend.requestedApi})`,
      ],
      ["Adapter", backend.adapter],
    );
    if (backend.webGpuFailure !== undefined) rows.push(["WebGPU failed", backend.webGpuFailure]);
  }
  if (snapshot.loadMs !== null) rows.push(["Load", `${integer.format(snapshot.loadMs)} ms`]);
  if (snapshot.world) {
    rows.push(
      ["World open", `${snapshot.world.openMs.toFixed(1)} ms`],
      ["World shards", integer.format(snapshot.world.shards)],
      [
        "Bundle (world pinned)",
        `${snapshot.bundleVersion ?? "–"} (${snapshot.world.pinnedBundleVersion})`,
      ],
    );
  }
  if (snapshot.coldStartMs !== null) {
    rows.push(["First world frame", `${integer.format(snapshot.coldStartMs)} ms after navigation`]);
  }
  rows.push(["Stored model files compacted", importCompactionText(snapshot.importCompaction)]);
  rows.push(
    [
      "Mode",
      snapshot.mode === "select"
        ? "select"
        : `${snapshot.mode} ${itemLabel(snapshot, snapshot.activeItem)}`,
    ],
    ["Connector records", connectorGapsText(snapshot)],
    [
      "Track not drawable",
      snapshot.trackNotDrawable.map((part) => `${part.id} ${part.title}`).join("; ") || "none",
    ],
    ["Unverified track poses", unverifiedTrackText(snapshot)],
    ["Ghost rotation", degrees(snapshot.ghostRot)],
    ["Road-edge snap", snapText(snapshot)],
    [
      "Cursor on lattice (LDU)",
      snapshot.hover ? `${snapshot.hover.x}, ${snapshot.hover.z}` : "off the ground",
    ],
    ["Plan origin (chunks)", plan ? `${plan.originChunkX}, ${plan.originChunkZ}` : "no plan"],
    ["Plan road edge joins", plan ? integer.format(plans.joinedRoadCells(plan.id)) : "no plan"],
    [
      "Lands at (plates)",
      snapshot.hover && snapshot.mode === "place" ? String(snapshot.hover.yPlates) : "–",
    ],
    [
      "Placement refused",
      snapshot.hover?.refusal && snapshot.mode === "place" ? snapshot.hover.refusal : "–",
    ],
    ["Last refusal", editor.lastRefusal?.reason ?? "none"],
    ["Stud check", snapshot.studChecks > 0 ? `Checking (${snapshot.studChecks})` : "done"],
    ["Placements", integer.format(snapshot.placements)],
    [
      "History (undo, redo)",
      `${integer.format(snapshot.history.undoDepth)}, ${integer.format(snapshot.history.redoDepth)}`,
    ],
    ["Part meshes", partMeshesText(snapshot.meshes)],
    ["Parts not drawn", undrawnPartsText(snapshot.meshes.undrawnParts)],
    ["Previews not drawn", undrawnPreviewsText(snapshot, previews.failed)],
    [
      "Far model meshes",
      meshCountsText(snapshot.meshes.farModelMeshes, "", "far-level part meshes are drawn instead"),
    ],
    ["Last edit latency", latencyText(snapshot.lastLatency, snapshot)],
    ["Rebuilt for it", rebuildText(snapshot.lastLatency)],
    ["Last edit split", splitText(snapshot.lastLatency)],
  );
  if (snapshot.studs) {
    rows.push(
      ["Studs drawn", integer.format(snapshot.studs.drawn)],
      [
        "Studs culled inside models",
        snapshot.studs.culledInsideModels === null
          ? "Checking"
          : integer.format(snapshot.studs.culledInsideModels),
      ],
      ["Studs culled under footprints", integer.format(snapshot.studs.culledUnderFootprints)],
    );
  }
  if (stats) {
    rows.push(
      ["Frame rate (rAF)", `${stats.fps.toFixed(1)} fps`],
      ["Draw calls", integer.format(stats.drawCalls)],
      ["Drawn triangles", integer.format(stats.triangles)],
      [
        "Render origin (chunks), rebases",
        `(${stats.renderOriginChunkX}, ${stats.renderOriginChunkZ}); ${stats.rebases}`,
      ],
      ["Tier (L)", snapshot.tier ?? "auto"],
      ...(snapshot.farTierError === null
        ? []
        : [["Far tier", `unavailable: ${snapshot.farTierError}`] as const]),
      ["Chunk tiers near/mid/far", `${stats.nearChunks} / ${stats.midChunks} / ${stats.farChunks}`],
      ["Projected stud pitch, nearest chunk", `${stats.nearestStudPitchPx.toFixed(1)} px`],
    );
  }
  const measured = snapshot.measurement;
  if (snapshot.measuring) rows.push(["Frame time (M)", "measuring…"]);
  else if (measured) {
    rows.push([
      "Frame time (M), GPU-synced",
      `median ${measured.medianFrameMs.toFixed(1)} ms, p95 ${measured.p95FrameMs.toFixed(1)} ms over ${measured.frames} frames`,
    ]);
  }
  return (
    <details
      className="editor-hud"
      open={open || snapshot.error !== null}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        panels.setOpen("stats", event.currentTarget.open);
      }}
    >
      <summary title={open ? "Fold the stats away" : "Show the editor's stats and readouts"}>
        <h2>Stats</h2>
        <span className="hud-glance">{glance}</span>
        {snapshot.meshes.undrawnParts.length > 0 && (
          <span className="hud-glance hud-glance-warning">
            {undrawnGlance(snapshot.meshes.undrawnParts.length)}
          </span>
        )}
      </summary>
      {snapshot.status === "loading" && <p>Loading the bundle and the 10 sets…</p>}
      {snapshot.error !== null && <p className="error">{snapshot.error}</p>}
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <section className="stats-section" aria-label="Go to">
        <h3>Go to a lattice point</h3>
        <GoTo editor={editor} />
      </section>
      {snapshot.modelImport?.report && <ImportPipelineRows report={snapshot.modelImport.report} />}
      <SelectionRollingBands editor={editor} snapshot={snapshot} />
      <TrackPanel snapshot={snapshot} />
      <RoadJoins editor={editor} snapshot={snapshot} />
    </details>
  );
}
