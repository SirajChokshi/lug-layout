import {
  SMART_TRACK_DOES,
  TOO_STEEP,
  noExactJoinText,
  refusedLayerText,
  colorDisplayName,
  commandSpec,
  heightText,
  libraryPieceEndText,
  lowClearanceText,
  TRACK_REASON,
  builderName,
  reasonText,
  studsText,
  noFitText,
  type IEditor,
  type IPlanService,
  type IPaletteSearch,
  type LoopClosureView,
  type TrackBlock,
  type TrackBrushChoice,
  type TrackChoiceView,
  type TrackDragView,
  type TrackExtendView,
  type TrackGapView,
  type TrackHeightView,
  type TrackLoopsView,
  type TrackPieceView,
  type TrackView,
} from "@brr/client";
import type { ShellSnapshot } from "./use-editor.ts";
import { useCallback, useId, useSyncExternalStore } from "react";
import { CrossingSummary } from "./crossing-summary.tsx";
import { Icon } from "./icons/icon.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import { shortcutText } from "./keys.tsx";
import { radioTabIndex, stepRadio } from "./radio-keys.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const LISTED_GAPS = 8;
const LISTED_LOOPS = 6;

const studs = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

function offsetText(gap: TrackGapView): string {
  if (gap.gapStuds === 0) return "on the same spot";
  const ahead = `${studs.format(Math.abs(gap.aheadStuds))} ${gap.aheadStuds >= 0 ? "ahead" : "behind"}`;
  return `${studs.format(gap.gapStuds)} studs apart (${ahead}, ${studs.format(Math.abs(gap.asideStuds))} aside)`;
}

function angleText(gap: TrackGapView): string {
  if (gap.headingErrorSteps === 0) {
    return gap.aheadStuds > 0 ? "facing each other" : "in line but overlapping";
  }
  const steps = Math.abs(gap.headingErrorSteps);
  return `${Math.abs(gap.headingErrorDegrees)}° out of line (${steps} curve ${steps === 1 ? "step" : "steps"})`;
}

function gapText(gap: TrackGapView, plans: IPlanService): string {
  const where = plans.location(gap.a.xLdu, gap.a.zLdu);
  return `Two open ends ${offsetText(gap)}, ${angleText(gap)}, ${where}. They don't join exactly.`;
}

function releaseOf(drag: TrackDragView): string {
  return drag.pieces === 0
    ? "release lays nothing"
    : "release lays the run and leaves that end open";
}

function joinBlockText(block: TrackBlock | null): string {
  return block
    ? `every exact join found ${reasonText(block)}`
    : "every exact join found would cross placed track, a plate, a model or itself";
}

function closureText(drag: TrackDragView): string {
  switch (drag.closure) {
    case "exact":
      return "joins the open end exactly";
    case "impossible":
      return drag.fitMiss.length === 0
        ? "no exact join exists with any run of these track pieces: release lays nothing"
        : `${noExactJoinText(drag.fitMiss)}; release lays nothing`;
    case "blocked":
      if (drag.noFit !== null) return `${noFitText(drag.noFit)}: release lays nothing`;
      if (drag.withheld) return `${joinBlockText(drag.blocked)}: ${releaseOf(drag)}`;
      return `${joinBlockText(drag.blocked)}: release lays nothing`;
    case "limit":
      return "the search hit its time limit before finding an exact join: release lays nothing";
    case "too-steep":
      return `${TOO_STEEP}: release lays nothing`;
    case "pending":
      return `a model under this join is still checking its studs: ${releaseOf(drag)}`;
    case null:
      if (drag.blocked && drag.pieces === 0) {
        return `the first piece ${reasonText(drag.blocked)}: release lays nothing`;
      }
      if (drag.blocked) {
        const stops = `stops short: the next piece ${reasonText(drag.blocked)}`;
        return drag.noFit === null ? stops : `${stops}; ${noFitText(drag.noFit)}`;
      }
      return drag.pieces === 0
        ? "drag away from the start"
        : `ends ${drag.missStuds.toFixed(1)} studs from the cursor`;
    default: {
      const unhandled: never = drag.closure;
      throw new Error(`unhandled closure ${String(unhandled)}`);
    }
  }
}

function heldRows(held: TrackPieceView): ReadonlyArray<readonly [string, string]> {
  const rows: Array<readonly [string, string]> = [
    ["Holding", held.label],
    [
      "Attach",
      held.snapped
        ? `end ${held.connector + 1} of ${held.connectors} on an open end, exactly${held.joins > 1 ? ` (${held.joins} ends join)` : ""}`
        : "free on the stud grid (R turns it): move onto an open end to attach",
    ],
  ];
  if (held.misses > 0) {
    rows.push([
      "Near miss",
      `${held.misses === 1 ? "an end" : `${held.misses} ends`} would sit close to another open end without joining (red)`,
    ]);
  }
  if (held.mirror !== null) rows.push(["X swaps to", held.mirror]);
  return rows;
}

function switchText(track: TrackView): string {
  const branching = track.switches.filter((s) => s.lever === "branching").length;
  return `${integer.format(track.switches.length)} (${integer.format(branching)} set to branch)`;
}

function dragRows(drag: TrackDragView): ReadonlyArray<readonly [string, string]> {
  return [
    ["Drawing from", drag.fromOpenEnd ? "an open end" : "a new start on the stud grid"],
    ["Ghost run", `${drag.pieces} pieces (${drag.straights} straight, ${drag.curves} curve)`],
    ["Join", closureText(drag)],
    ["Solve", `${drag.solveMs.toFixed(2)} ms`],
  ];
}

function withheldText(track: TrackView): string | null {
  const outcome = track.lastCommit === null ? "nothing laid" : "laid, end left open";
  switch (track.lastWithheld) {
    case "unsupported":
      return `${outcome}: ${joinBlockText(track.lastBlock)}`;
    case "pending":
      return `${outcome}: a model under the join was still checking its studs`;
    case null:
      return null;
    default: {
      const unhandled: never = track.lastWithheld;
      throw new Error(`unhandled withheld join ${String(unhandled)}`);
    }
  }
}

function laidText(track: TrackView): string {
  const withheld = withheldText(track);
  if (withheld) return withheld;
  if (track.lastCommit === "joined") return "laid and joined exactly";
  if (!track.lastBlock) return "laid with an open end";
  const stopped = `laid, stopped short: the next piece ${reasonText(track.lastBlock)}`;
  return track.lastNoFit === null ? stopped : `${stopped}; ${noFitText(track.lastNoFit)}`;
}

function unsupportedText(track: TrackView): string {
  if (track.unsupported === null) return "not checked yet";
  if (track.unsupported === 0) return "none";
  const { lastUnsupported } = track;
  const block = lastUnsupported?.block;
  const on =
    block?.code === TRACK_REASON.runsInto || block?.code === TRACK_REASON.onStudlessTop
      ? block.subjects[0]?.name
      : undefined;
  const where = on === undefined ? "" : ` (last laid: on ${builderName(on)})`;
  const tilted = lastUnsupported?.tilted ?? 0;
  const ramp =
    tilted > 0
      ? `; ${integer.format(tilted)} of the last laid on a ramp with an end resting on nothing`
      : "";
  return `${integer.format(track.unsupported)} with no anti-stud exactly on a stud${where}${ramp}`;
}

function lowBridgesText(track: TrackView): string {
  if (track.lowClearance === null) return "waiting for the catalog's train measurements";
  if (track.lowClearance === 0) return "none";
  const last = track.lastLowClearance;
  const lastLaid = last ? ` (last laid: ${lowClearanceText(last)})` : "";
  return `${integer.format(track.lowClearance)} too low for the tallest train${lastLaid}`;
}

function commitText(track: TrackView): string {
  switch (track.lastCommit) {
    case "joined":
    case "laid":
      return laidText(track);
    case "refused-impossible":
      return track.lastFitMiss.length === 0
        ? "refused: no exact join exists"
        : `refused: ${noExactJoinText(track.lastFitMiss)}`;
    case "refused-blocked":
      return track.lastBlock
        ? `refused: every exact join ${reasonText(track.lastBlock)}`
        : "refused: every exact join would cross track, a plate, a model or itself";
    case "refused-limit":
      return "refused: search hit its time limit";
    case "refused-too-steep":
      return `refused: ${TOO_STEEP}`;
    case "refused-changed":
      return "refused: the layout changed while the run's piers were being built";
    case "refused-layer":
      return `refused: ${refusedLayerText(track.lastBlock)}`;
    case "refused-piers":
      return "refused: the run's piers can't be built";
    case "switch-straight":
      return "switch thrown to the straight route";
    case "switch-branching":
      return "switch thrown to the branching route";
    case null:
      return withheldText(track) ?? "none yet";
    default: {
      const unhandled: never = track.lastCommit;
      throw new Error(`unhandled commit ${String(unhandled)}`);
    }
  }
}

export function TrackPanel({
  snapshot,
  plans,
}: {
  readonly snapshot: ShellSnapshot;
  readonly plans: IPlanService;
}) {
  const { track } = snapshot;
  if (!track || (snapshot.mode !== "track" && track.pieces === 0)) return null;
  const rows: Array<readonly [string, string]> = [
    ["Pieces laid", integer.format(track.pieces)],
    ["Model pieces on the ζ₁₆ field", integer.format(track.modelPieces)],
    ["Model pieces in a run frame, joined only inside it", integer.format(track.runFramePieces)],
    [
      "Model pieces derived at import from the part's own geometry, connectors unverified",
      integer.format(track.derivedPieces),
    ],
    [
      "Model pieces off the field or unanchored, not joined",
      integer.format(track.offField + track.unanchored),
    ],
    ...track.bom.map((line): readonly [string, string] => [
      `${line.piece} ${line.title}`,
      `× ${line.count}`,
    ]),
    ["Exact joins", integer.format(track.joins)],
    ["Open ends", integer.format(track.openEnds)],
    ["Coincident ends not joined", integer.format(track.coincidentEndIssues)],
    ["Near-miss gaps", integer.format(track.gaps.length)],
    ["Switches", switchText(track)],
    ["Unsupported pieces", unsupportedText(track)],
    ["Low bridges", lowBridgesText(track)],
    ["Level crossings", integer.format(track.crossings.length)],
    ["Last release", commitText(track)],
  ];
  if (track.held) rows.push(...heldRows(track.held));
  if (track.drag) rows.push(...dragRows(track.drag));
  if (track.solve) {
    rows.push([
      "Solver per pointer move",
      `median ${track.solve.medianMs.toFixed(2)} ms, p95 ${track.solve.p95Ms.toFixed(2)} ms, max ${track.solve.maxMs.toFixed(2)} ms (last ${integer.format(track.solve.samples)} moves)`,
    ]);
  }
  return (
    <section
      className="stats-section track-panel"
      aria-label="Track"
      data-track-pieces={track.pieces}
      data-model-pieces={track.modelPieces}
      data-derived-pieces={track.derivedPieces}
      data-run-frame-pieces={track.runFramePieces}
      data-off-field={track.offField}
      data-unanchored={track.unanchored}
      data-open-ends={track.openEnds}
      data-joins={track.joins}
      data-last-commit={track.lastCommit ?? ""}
      data-closure={track.drag?.closure ?? ""}
      data-gaps={track.gaps.length}
      data-switches={track.switches.map((s) => s.lever).join(",")}
      data-held={track.held?.item ?? ""}
      data-snapped={track.held?.snapped ? "1" : ""}
      data-held-misses={track.held?.misses ?? 0}
      data-withheld={track.lastWithheld ?? ""}
      data-unsupported={track.unsupported ?? ""}
      data-low-clearance={track.lowClearance ?? ""}
      data-last-unsupported={track.lastUnsupported?.pieces ?? 0}
      data-crossings={track.crossings.length}
      data-crossing-ramps={track.crossings.reduce(
        (sum, crossing) => sum + crossing.ramps.reduce((count, ramp) => count + ramp.count, 0),
        0,
      )}
    >
      <h3>Track</h3>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {track.crossings.length > 0 && (
        <ul className="track-crossings" aria-label="Level crossings">
          {track.crossings.map((crossing, index) => (
            <li key={`${index}-${crossing.roadwayCells}`}>
              <CrossingSummary crossing={crossing} index={index} />
            </li>
          ))}
        </ul>
      )}
      {track.gaps.length > 0 && (
        <ul className="track-gaps" aria-label="Near-miss gaps">
          {track.gaps.slice(0, LISTED_GAPS).map((gap) => (
            <li
              key={`${gap.a.xLdu},${gap.a.zLdu},${gap.b.xLdu},${gap.b.zLdu}`}
              className="mismatch"
            >
              {gapText(gap, plans)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function choiceLabel(choice: TrackChoiceView): string {
  switch (choice.kind) {
    case "straight":
      return "Straight";
    case "left":
      return "Curve left";
    case "right":
      return "Curve right";
    case "piece":
      return choice.piece.label;
    case "join":
      return `Join: ${choice.straights + choice.curves} pieces`;
    case "descent":
      return "Down to the table";
    default: {
      const unhandled: never = choice;
      throw new Error(`unhandled choice ${String(unhandled)}`);
    }
  }
}

function choiceDetail(choice: TrackChoiceView): string {
  const run =
    choice.kind === "piece"
      ? libraryPieceEndText(choice.piece)
      : `${choice.straights} straight, ${choice.curves} curve`;
  if (choice.blocked) return `${run}; it ${reasonText(choice.blocked)}`;
  return choice.joinsEnd ? `${run}; joins an open end exactly` : run;
}

interface ExtendStripProps {
  readonly editor: IEditor;
  readonly extend: TrackExtendView;
}

function ExtendStrip({ editor, extend }: ExtendStripProps) {
  const current = extend.choices[extend.index];
  return (
    <div
      className="track-extend"
      data-choice={current?.kind ?? ""}
      data-choice-index={extend.index}
      data-choice-pieces={current ? current.straights + current.curves : 0}
      data-choice-joins={current?.joinsEnd ? "true" : "false"}
      data-choice-blocked={current?.blocked ? "true" : "false"}
      data-unjoined={extend.unjoined?.refusal ?? ""}
    >
      <ol aria-label="Choices for the next piece">
        {extend.choices.map((choice, index) => (
          <li key={`${choice.kind}-${index}`}>
            <button
              type="button"
              aria-pressed={index === extend.index}
              className={choice.blocked ? "blocked" : choice.joinsEnd ? "joins" : undefined}
              title={choiceDetail(choice)}
              onClick={() => editor.selectTrackChoice(index)}
            >
              {choiceLabel(choice)}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function brushMeta(choice: TrackBrushChoice): string {
  if (choice.pieces === 0) return "not in the catalog yet";
  const pieces = piecesText(choice.pieces);
  if (choice.tool === null) return `${pieces}, no straight and curve to draw with`;
  return pieces;
}

function brushName(choice: TrackBrushChoice): string {
  const labelNamesColor = choice.label !== choice.name;
  const color = choice.color && !labelNamesColor ? `, ${colorDisplayName(choice.color.name)}` : "";
  const vendor =
    choice.thirdPartyVendor === null ? "" : ` (third-party: ${choice.thirdPartyVendor})`;
  return `${choice.label}${vendor}${color}`;
}

function brushTitle(choice: TrackBrushChoice): string {
  return `${brushName(choice)}: ${brushMeta(choice)}`;
}

function notDrawableText(choices: ReadonlyArray<TrackBrushChoice>): string {
  const byReason = new Map<string, TrackBrushChoice[]>();
  for (const choice of choices) {
    const reason = brushMeta(choice);
    byReason.set(reason, [...(byReason.get(reason) ?? []), choice]);
  }
  const groups = [...byReason].map(
    ([reason, named]) => `${named.map(brushName).join(", ")} (${reason})`,
  );
  return `Not drawable: ${groups.join("; ")}`;
}

function selectedBrush(snapshot: ShellSnapshot): TrackBrushChoice | undefined {
  const category = snapshot.trackBrushes.find((choice) => choice.brush === snapshot.trackCategory);
  if (
    category !== undefined &&
    category.tool === null &&
    category.pieces > 0 &&
    category.thirdPartyVendor !== null &&
    snapshot.allowThirdParty
  ) {
    return category;
  }
  return snapshot.trackBrushes.find((choice) => choice.active);
}

function TrackBrushRow({
  editor,
  snapshot,
}: {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
}) {
  const noteId = useId();
  const drawable = snapshot.trackBrushes.filter((choice) =>
    choice.thirdPartyVendor === null
      ? choice.tool !== null
      : snapshot.allowThirdParty && (choice.tool !== null || choice.pieces > 0),
  );
  const active = selectedBrush(snapshot);
  const undrawable = snapshot.trackBrushes.filter((choice) => choice.tool === null);
  return (
    <>
      {snapshot.trackBrushes.length === 0 ? (
        snapshot.trackTools.length > 0 && (
          <div className="property-row track-brush-panel">
            <span className="property-label">System</span>
            <div
              className="segmented track-brushes"
              role="radiogroup"
              aria-label="Draw with"
              onKeyDown={stepRadio}
            >
              {snapshot.trackTools.map((tool, index) => {
                const item = snapshot.catalog.find((candidate) => candidate.id === tool.item);
                return (
                  <button
                    key={tool.item}
                    type="button"
                    role="radio"
                    className="track-brush"
                    data-brush={tool.item}
                    aria-checked={tool.active}
                    tabIndex={radioTabIndex(
                      tool.active,
                      snapshot.trackTools.every((other) => !other.active),
                      index,
                    )}
                    disabled={snapshot.readOnly}
                    title={item?.label}
                    onClick={() => editor.chooseItem(tool.item)}
                  >
                    {item?.shortLabel ?? tool.item}
                  </button>
                );
              })}
            </div>
          </div>
        )
      ) : (
        <div className="property-row track-brush-panel" data-track-brush={active?.brush ?? ""}>
          <span className="property-label">System</span>
          <div
            className="segmented track-brushes"
            role="radiogroup"
            aria-label="Draw with"
            aria-describedby={undrawable.length > 0 ? noteId : undefined}
            onKeyDown={stepRadio}
          >
            {drawable.map((choice, index) => (
              <button
                key={choice.brush}
                type="button"
                role="radio"
                className="track-brush"
                data-brush={choice.brush}
                aria-checked={active?.brush === choice.brush}
                tabIndex={radioTabIndex(
                  active?.brush === choice.brush,
                  active === undefined,
                  index,
                )}
                disabled={snapshot.status !== "ready"}
                title={brushTitle(choice)}
                onClick={() => editor.chooseTrackBrush(choice.brush)}
              >
                <span
                  className="track-brush-swatch"
                  aria-hidden="true"
                  style={{ background: choice.color?.rgb ?? "transparent" }}
                />
                {choice.label}
              </button>
            ))}
          </div>
          {undrawable.length > 0 && (
            <p id={noteId} className="property-note">
              {notDrawableText(undrawable)}
            </p>
          )}
        </div>
      )}
      {snapshot.thirdPartyVendors.length > 0 && (
        <div className="property-row">
          <span className="property-label">Third-party</span>
          <label className="property-check" title="Not LEGO parts">
            <input
              type="checkbox"
              data-third-party-toggle=""
              checked={snapshot.allowThirdParty}
              disabled={snapshot.readOnly}
              onChange={(event) => {
                const allow = event.currentTarget.checked;
                editor.setAllowThirdParty(allow);
                const first = snapshot.trackBrushes.find(
                  (choice) => choice.thirdPartyVendor !== null && choice.pieces > 0,
                );
                if (allow && first !== undefined && editor.snapshot().allowThirdParty) {
                  editor.chooseTrackBrush(first.brush);
                }
              }}
            />
            {`Third-party track (${snapshot.thirdPartyVendors.join(", ")})`}
          </label>
          {snapshot.thirdPartyRefusal !== null && (
            <p className="property-note" role="status" data-third-party-refusal="">
              {snapshot.thirdPartyRefusal}
            </p>
          )}
        </div>
      )}
    </>
  );
}

function TrackHeightRows({
  editor,
  snapshot,
  height,
}: {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
  readonly height: TrackHeightView;
}) {
  const { drawingPlates, rampPlates } = height;
  const smart = snapshot.track?.smart === true;
  const piersStatus = piersStatusText(snapshot.track);
  const { title, keys } = commandSpec("toggle-smart-track");
  const smartNoteId = useId();
  return (
    <>
      <div
        className="property-row track-height-panel"
        data-drawing-plates={drawingPlates}
        data-ramp-plates={rampPlates}
        data-tallest-train-ldu={height.tallestTrain?.heightLdu ?? ""}
        data-placing-piers={snapshot.track?.placingPiers ? "true" : "false"}
      >
        <span className="property-label">Height</span>
        <div className="stepper">
          <button
            type="button"
            aria-label="Draw one plate lower"
            title={`Draw one plate lower (${shortcutText("lower-track")})`}
            disabled={drawingPlates === 0 || snapshot.readOnly}
            onClick={() => editor.raiseTrack(-1)}
          >
            <Icon name="minus" />
          </button>
          <output aria-label="Drawing height">{heightText(height.drawingLdu)}</output>
          <button
            type="button"
            aria-label="Draw one plate higher"
            title={`Draw one plate higher (${shortcutText("raise-track")})`}
            disabled={snapshot.readOnly}
            onClick={() => editor.raiseTrack(1)}
          >
            <Icon name="plus" />
          </button>
        </div>
      </div>
      <div className="property-row" role="group" aria-label="Ramp rise per piece">
        <span className="property-label">Ramp</span>
        <div className="segmented">
          {height.rampRates.map((rate) => (
            <button
              key={rate}
              type="button"
              aria-pressed={rate === rampPlates}
              aria-label={`${rate} ${rate === 1 ? "plate" : "plates"} a piece`}
              disabled={snapshot.readOnly}
              onClick={() => editor.setTrackRampPlates(rate)}
            >
              {`${rate} ${rate === 1 ? "plate" : "plates"}`}
            </button>
          ))}
        </div>
        {drawingPlates > 0 && (
          <p className="property-note">
            {rampPlanText(drawingPlates, rampPlates, height.straightStuds)}
          </p>
        )}
      </div>
      <div className="property-row">
        <span className="property-label">Smart track</span>
        <button
          type="button"
          className="switch-button"
          aria-pressed={smart}
          aria-label={title}
          aria-keyshortcuts={keys[0]?.key}
          aria-describedby={smartNoteId}
          data-action="toggle-smart-track"
          disabled={snapshot.readOnly}
          title={`${title} (${shortcutText("toggle-smart-track")})`}
          onClick={() => editor.setSmartTrack(!smart)}
        >
          <span className="switch-knob" aria-hidden="true" />
        </button>
        <p id={smartNoteId} className="property-note">
          {SMART_TRACK_DOES}
        </p>
      </div>
      <div className="property-row">
        <span className="property-label">Piers</span>
        <label className="property-check">
          <input
            type="checkbox"
            checked={height.buildPiers}
            disabled={snapshot.readOnly}
            onChange={(event) => editor.setTrackBuildPiers(event.currentTarget.checked)}
          />
          Build piers under raised track
        </label>
        {piersStatus !== null && (
          <p className="property-note" role="status">
            {piersStatus}
          </p>
        )}
      </div>
    </>
  );
}

function rampPlanText(drawingPlates: number, rampPlates: number, straightStuds: number): string {
  const pieceCount = Math.ceil(drawingPlates / rampPlates);
  const plates = `${drawingPlates} ${drawingPlates === 1 ? "plate" : "plates"}`;
  return `A new run starts at ${plates}. Climbing to it from the table takes ${piecesText(pieceCount)} (${integer.format(pieceCount * straightStuds)} studs of straights) at this ramp.`;
}

function piersStatusText(track: TrackView | null): string | null {
  if (track === null) return null;
  if (track.placingPiers) return "Building piers…";
  const built = track.lastPiers;
  if (built === 0) return null;
  return `Built ${integer.format(built)} ${built === 1 ? "pier" : "piers"} under the last run.`;
}

function piecesText(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "piece" : "pieces"}`;
}

function loopText(closure: LoopClosureView): string {
  return closure.parts
    .map((line) => `${integer.format(line.count)} × ${line.part} ${line.title}`)
    .join(", ");
}

function checkingText(loops: TrackLoopsView): string {
  return loops.pairs === null ? "Checking…" : `Checking ${loops.checked} of ${loops.pairs}…`;
}

function TrackLoops({ editor, track }: { readonly editor: IEditor; readonly track: TrackView }) {
  const { loops } = track;
  const scanning = loops.pairs === null || loops.checked < loops.pairs;
  const closable = track.held === null && track.drag === null;
  const unlisted = loops.closures.length - LISTED_LOOPS;
  return (
    <div
      className="property-block track-loops-panel"
      role="group"
      aria-label="Close gaps"
      data-closures={loops.closures.length}
      data-scanning={scanning ? "true" : "false"}
      data-waiting={loops.waiting}
      data-previewed={loops.previewed ?? ""}
    >
      <h3 className="property-block-title">Close gaps</h3>
      {loops.closures.length > 0 && (
        <ol aria-label="Gaps that close exactly">
          {loops.closures.slice(0, LISTED_LOOPS).map((closure) => (
            <li
              key={closure.key}
              data-pieces={closure.pieces}
              data-previewed={closure.key === loops.previewed ? "true" : "false"}
            >
              <button
                type="button"
                disabled={!closable}
                onPointerEnter={() => editor.previewTrackLoop(closure.key)}
                onPointerLeave={() => editor.previewTrackLoop(null)}
                onFocus={() => editor.previewTrackLoop(closure.key)}
                onBlur={() => editor.previewTrackLoop(null)}
                onClick={(event) => editor.closeTrackLoop(closure.key, event.timeStamp)}
                title={
                  closure.mixedRails === null
                    ? `${loopText(closure)} · ${studsText(closure.gapLdu)} studs apart`
                    : `${loopText(closure)} · ${studsText(closure.gapLdu)} studs apart · ${closure.mixedRails}`
                }
              >
                {closure.mixedRails === null
                  ? `Close with ${piecesText(closure.pieces)}`
                  : `Close with ${piecesText(closure.pieces)} · ${closure.mixedRails}`}
              </button>
            </li>
          ))}
        </ol>
      )}
      {unlisted > 0 && <p>{`${integer.format(unlisted)} more`}</p>}
      {scanning && <p role="status">{checkingText(loops)}</p>}
      {!scanning && loops.waiting > 0 && (
        <p role="status">{`${integer.format(loops.waiting)} waiting on studs`}</p>
      )}
      {!scanning && loops.waiting === 0 && loops.closures.length === 0 && <p>No exact closes</p>}
    </div>
  );
}

export function TrackToolSection({
  editor,
  snapshot,
  search,
  revealed = false,
}: {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
  readonly search: IPaletteSearch;
  readonly revealed?: boolean;
}) {
  const browsing = useSyncExternalStore(
    useCallback((listener: () => void) => search.subscribe(listener), [search]),
    () => search.snapshot().tab === "track",
  );
  const active = selectedBrush(snapshot);
  if (snapshot.mode !== "track") {
    if (!browsing && !revealed && snapshot.thirdPartyRefusal === null) return null;
    return (
      <InspectorSection className="track-tool-section" title="Track" glance={active?.label}>
        <TrackBrushRow editor={editor} snapshot={snapshot} />
      </InspectorSection>
    );
  }
  const { track } = snapshot;
  const extend = track?.extend ?? null;
  const closing = track !== null && !snapshot.readOnly && track.openEnds >= 2;
  return (
    <InspectorSection className="track-tool-section" title="Draw track" glance={active?.label}>
      <TrackBrushRow editor={editor} snapshot={snapshot} />
      {track && <TrackHeightRows editor={editor} snapshot={snapshot} height={track.height} />}
      {extend && (
        <div className="property-block track-extend-panel" role="group" aria-label="Next piece">
          <h3 className="property-block-title">Next piece</h3>
          <ExtendStrip editor={editor} extend={extend} />
        </div>
      )}
      {closing && <TrackLoops editor={editor} track={track} />}
    </InspectorSection>
  );
}
