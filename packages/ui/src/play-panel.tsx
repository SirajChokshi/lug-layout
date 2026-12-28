import {
  PLAY_CAMERA_MODES,
  PLAY_THROTTLE_STEP_LDU_PER_S,
  STUD_LDU,
  trainName,
  underWay,
  type IEditor,
  type IRunningGear,
  type ITrainPlay,
  type PlayCameraMode,
  type PlayMissing,
  type PlayRouteView,
  type PlaySnapshot,
  type PlaySwitchView,
  type PlayTrainView,
  type ShellMode,
} from "@brr/client";
import { shortcutText } from "./keys.tsx";
import { PlayLeaveButton } from "./play-leave-button.tsx";
import { consoleSwitchPointer, usePointedSwitch } from "./pointed-switch.ts";
import { RunningGearPanel } from "./running-gear-panel.tsx";
import { TrainRename } from "./train-rename.tsx";
import { useShellSnapshot, type ShellSnapshot } from "./use-editor.ts";
import { usePlaySnapshot } from "./use-play.ts";
import { switchWay } from "./switch-way.ts";

const MISSING_TEXT: Readonly<Record<PlayMissing, string>> = {
  track: "There's no track yet. Lay some in Build, then set a train on it.",
  train:
    "No train stands on the rails. In Build, pick a train from the Sets tab's Trains shelf or import your own, and set it on the track.",
};

const CAMERA_NAMES: Readonly<Record<PlayCameraMode, string>> = {
  free: "Free",
  follow: "Follow",
  chase: "Chase",
  cab: "Cab",
};

const CAMERA_TITLES: Readonly<Record<PlayCameraMode, string>> = {
  free: "Leave the camera where you put it",
  follow: "Keep the train you drive in view, moving only as it nears the edge",
  chase: "Ride behind the train you drive",
  cab: "Look ahead from the front of the train you drive",
};

function studsPerSecond(lduPerS: number): string {
  return (Math.abs(lduPerS) / STUD_LDU).toFixed(1);
}

const HELD_BY_ITSELF = "held by its own cars on the track ahead";

function throttleText(lduPerS: number): string {
  if (lduPerS === 0) return "stopped";
  return `${studsPerSecond(lduPerS)} studs/s ${lduPerS < 0 ? "backward" : "forward"}`;
}

function heldText(
  held: PlayTrainView | undefined,
  label: string | null,
  trains: ReadonlyArray<PlayTrainView>,
): string {
  const train = held?.heldByTrain ?? null;
  if (train !== null && train === held?.index) return HELD_BY_ITSELF;
  if (train === null) return `held by ${label ?? "a train"}`;
  const holder = trains[train];
  return holder?.named ? `held by ${holder.label}` : `held by train ${train + 1}`;
}

const AT_THE_END = "at the end of the line";
const AT_THE_STATION = "stopped at the station";
const DRIVEN_BY_HAND = -1;

function atTheEnd(train: PlayTrainView | undefined): boolean {
  return train !== undefined && train.endAhead && train.speedLduPerS === 0;
}

function motionText(snapshot: PlaySnapshot): string {
  if (snapshot.derailSpeedLduPerS > 0) return "derailed";
  const driven = snapshot.trains[snapshot.driven];
  if (snapshot.speedLduPerS === 0) {
    if (snapshot.autopilot === "dwelling") return AT_THE_STATION;
    if (driven?.signal) return "stopped at the red signal";
    if (snapshot.autopilot === "turning" || atTheEnd(driven)) return AT_THE_END;
    if (!underWay(snapshot)) return "stopped";
    if (snapshot.heldBy === null) return "starting";
    return heldText(driven, snapshot.heldBy, snapshot.trains);
  }
  const direction = snapshot.direction < 0 ? "backward" : "forward";
  if (driven?.endAhead && !snapshot.derailAtOpenEnds) {
    return `${direction}, braking for the end of the line`;
  }
  return direction;
}

function pullAwayText(snapshot: PlaySnapshot): string | null {
  const driven = snapshot.trains[snapshot.driven];
  if (!atTheEnd(driven) || snapshot.derailSpeedLduPerS > 0) return null;
  return `The line ends ahead. ${snapshot.direction < 0 ? "Forward" : "Back"} pulls away.`;
}

function openEndsText(snapshot: PlaySnapshot): string | null {
  const { openEnds, derailAtOpenEnds } = snapshot;
  if (openEnds === 0) return null;
  const ends = openEnds === 1 ? "1 open end" : `${openEnds} open ends`;
  return derailAtOpenEnds
    ? `${ends}: trains run off and derail there.`
    : `${ends}: trains stop short of them, as at a buffer stop.`;
}

function trainStateText(train: PlayTrainView, trains: ReadonlyArray<PlayTrainView>): string {
  if (train.derailSpeedLduPerS > 0) return "derailed";
  if (atTheEnd(train)) return AT_THE_END;
  if (train.blockedBy !== null && train.speedLduPerS === 0) return `stopped at ${train.blockedBy}`;
  if (train.signal !== null && train.speedLduPerS === 0) return "stopped at the red signal";
  if (train.speedLduPerS !== 0) return `${studsPerSecond(train.speedLduPerS)} studs/s`;
  if (train.autopilot === "dwelling") return AT_THE_STATION;
  if (train.heldBy !== null && underWay(train)) {
    return heldText(train, train.heldBy, trains);
  }
  return "stopped";
}

function routeName(route: PlayRouteView): string {
  const kind = route.kind === "loop" ? "Loop" : "Shuttle";
  const length = Math.round(route.lengthLdu / STUD_LDU);
  return `${kind} ${route.index + 1} · ${length} studs${route.behind ? ", back" : ""}`;
}

function waitingText(snapshot: PlaySnapshot, editor: ShellSnapshot): string {
  if (snapshot.status === "loading") return "Setting the trains on the rails…";
  return editor.studChecks > 0 ? "Checking studs before the trains run…" : "Opening the world…";
}

function switchState(view: PlaySwitchView): string {
  if (view.lock !== null) return "Locked";
  return switchWay(view);
}

const LEVER_GLYPH_TILT_DEGREES = 30;

function SwitchLeverGlyph({ branch }: { readonly branch: PlaySwitchView["branch"] }) {
  return (
    <svg
      className="play-switch-lever"
      viewBox="-8 -14 16 18"
      aria-hidden="true"
      data-lever={branch ? "branching" : "straight"}
    >
      <g transform={`rotate(${branch ? LEVER_GLYPH_TILT_DEGREES : -LEVER_GLYPH_TILT_DEGREES})`}>
        <line y2={-9} />
        <circle cy={-9} r={2.5} />
      </g>
      <circle r={3} />
    </svg>
  );
}

function switchTitle(view: PlaySwitchView): string {
  const set = switchWay(view).toLowerCase();
  return view.lock === null
    ? `${view.label}, set ${set}. Click to throw it.`
    : `${view.label}, set ${set}. ${view.lock.why}. ${view.lock.unlock}.`;
}

function ConsoleNotice({
  play,
  snapshot,
}: {
  readonly play: ITrainPlay;
  readonly snapshot: PlaySnapshot;
}) {
  const pullAway = pullAwayText(snapshot);
  return (
    <>
      {snapshot.derailSpeedLduPerS > 0 && (
        <div className="play-derailed" role="alert">
          <span>Derailed at {studsPerSecond(snapshot.derailSpeedLduPerS)} studs/s</span>
          <button type="button" data-action="rerail" onClick={() => play.rerail()}>
            Rerail<span className="key-hint"> ({shortcutText("rerail")})</span>
          </button>
        </div>
      )}
      {snapshot.derailSpeedLduPerS === 0 && pullAway !== null && (
        <p className="play-end-of-line" role="status">
          {pullAway}
        </p>
      )}
      <p className={snapshot.notice === null ? "visually-hidden" : "play-error"} role="status">
        {snapshot.notice !== null && <span key={snapshot.refusedThrows}>{snapshot.notice}</span>}
      </p>
    </>
  );
}

export function PlayConsole({ play }: { readonly play: ITrainPlay }) {
  const snapshot = usePlaySnapshot(play);
  const pointed = usePointedSwitch();
  if (snapshot.status !== "running") return null;
  const derailed = snapshot.derailSpeedLduPerS > 0;
  const max = snapshot.maxSpeedLduPerS;
  const target = snapshot.targetLduPerS;
  const driven = snapshot.trains[snapshot.driven];
  return (
    <div className="play-console" role="group" aria-label="Driving console">
      <ConsoleNotice play={play} snapshot={snapshot} />
      <div className="play-console-row">
        <p className="play-speedometer">
          {driven !== undefined &&
            snapshot.trains.filter((train) => train.active !== false).length > 1 && (
              <span className="play-console-train">{trainName(driven)}</span>
            )}
          <span className="play-speed">{studsPerSecond(snapshot.speedLduPerS)}</span>
          <span className="play-motion">
            {!derailed && snapshot.speedLduPerS !== 0 && "studs/s "}
            <span aria-live="polite">{motionText(snapshot)}</span>
          </span>
        </p>
        <div className="play-drive">
          <button
            type="button"
            data-action="drive-back"
            aria-pressed={target < 0}
            disabled={derailed}
            onClick={() => play.drive(-max / 2)}
          >
            ◀ Back
          </button>
          <button
            type="button"
            className="play-stop"
            disabled={derailed}
            aria-disabled={!underWay(snapshot)}
            onClick={() => play.drive(0)}
          >
            Stop<span className="key-hint"> ({shortcutText("stop-train")})</span>
          </button>
          <button
            type="button"
            data-action="drive-forward"
            aria-pressed={target > 0}
            disabled={derailed}
            onClick={() => play.drive(max / 2)}
          >
            Forward ▶
          </button>
        </div>
        <div className="play-throttle">
          <button
            type="button"
            data-action="throttle-down"
            aria-label="Throttle back"
            title={`Throttle back (${shortcutText("throttle-down")})`}
            disabled={derailed}
            aria-disabled={target <= -max}
            onClick={() => play.drive(target - PLAY_THROTTLE_STEP_LDU_PER_S)}
          >
            −
          </button>
          <label className="play-throttle-track">
            <span className="visually-hidden">Throttle</span>
            <input
              type="range"
              min={-max}
              max={max}
              step={PLAY_THROTTLE_STEP_LDU_PER_S / 2}
              value={target}
              aria-valuetext={throttleText(target)}
              disabled={derailed}
              onChange={(event) => play.drive(Number(event.target.value))}
            />
          </label>
          <button
            type="button"
            data-action="throttle-up"
            aria-label="Throttle forward"
            title={`Throttle forward (${shortcutText("throttle-up")})`}
            disabled={derailed}
            aria-disabled={target >= max}
            onClick={() => play.drive(target + PLAY_THROTTLE_STEP_LDU_PER_S)}
          >
            +
          </button>
        </div>
      </div>
      {snapshot.switches.length > 0 && (
        <ul className="play-console-switches" aria-label="Switches">
          {snapshot.switches.map((view) => (
            <li key={view.index}>
              <button
                type="button"
                className="play-switch"
                data-switch={view.index}
                data-locked={view.lock !== null}
                data-paired={pointed === view.index}
                aria-pressed={view.branch !== null}
                title={switchTitle(view)}
                onClick={() => play.throwSwitch(view.index)}
                {...consoleSwitchPointer(view.index)}
              >
                <span className="play-switch-number">{view.index + 1}</span>
                <SwitchLeverGlyph branch={view.branch} /> {switchState(view)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="play-console-row play-operations">
        <button
          type="button"
          data-action="autopilot"
          aria-pressed={snapshot.autopilot !== "off"}
          disabled={derailed}
          onClick={() => play.setAutopilot(snapshot.autopilot === "off")}
        >
          {snapshot.autopilot === "dwelling"
            ? "At station"
            : snapshot.autopilot === "turning"
              ? "At the end"
              : "Autopilot"}
        </button>
        <button
          type="button"
          data-action="mark-stations"
          aria-pressed={snapshot.markingStations}
          onClick={() => play.setMarkingStations(!snapshot.markingStations)}
        >
          {snapshot.markingStations ? "Click track to add a station" : "Stations"}
        </button>
        <button
          type="button"
          data-action="choose-signals"
          aria-pressed={snapshot.choosingSignals}
          onClick={() => play.setChoosingSignals(!snapshot.choosingSignals)}
        >
          Signals
        </button>
      </div>
      {snapshot.stationsNotice && (
        <p className="play-error" data-stations-notice="">
          {snapshot.stationsNotice}
        </p>
      )}
    </div>
  );
}

interface PlayPanelProps {
  readonly editor: IEditor;
  readonly play: ITrainPlay;
  readonly runningGear: IRunningGear;
  readonly returnTo: ShellMode;
  readonly onLeave: () => void;
}

function TrainLists({ editor, running }: { readonly editor: IEditor; readonly running: boolean }) {
  const { trains, notRunning } = useShellSnapshot(editor);
  const listed = trains.flatMap((train, index) =>
    running && train.onRails ? [] : [{ train, index }],
  );
  return (
    <>
      {listed.length > 0 && (
        <ul className="play-trains" aria-label="Trains on the rails">
          {listed.map(({ train, index }) => (
            <li key={train.slot} data-on-rails={train.onRails}>
              {train.label}{" "}
              {train.renamable && (
                <TrainRename
                  train={train.slot}
                  name={train.label}
                  named={train.named}
                  disabled={editor.snapshot().readOnly}
                  onRename={(name, eventTimeMs) => editor.renameTrain(index, name, eventTimeMs)}
                />
              )}
              {!train.onRails && (
                <>
                  <span className="play-error"> — off the rails</span>{" "}
                  <button
                    type="button"
                    onClick={(event) => editor.removeTrain(index, event.timeStamp)}
                  >
                    Remove
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {notRunning.length > 0 && (
        <ul className="play-trains" aria-label="Models that won't run">
          {notRunning.map((model) => (
            <li key={model.item} data-not-running={model.item}>
              {model.label}
              {model.placed > 1 ? ` ×${model.placed}` : ""}
              <span className="play-error">
                {model.runs ? " — runs on the rails, but " : " — won't run on the rails: "}
                {model.reason}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function PlayCoupling({
  play,
  snapshot,
}: {
  readonly play: ITrainPlay;
  readonly snapshot: PlaySnapshot;
}) {
  const driven = snapshot.trains[snapshot.driven];
  if (!driven) return null;
  const cuts = driven.uncoupleAfter ?? [];
  const other =
    driven.coupleWith === undefined || driven.coupleWith === null
      ? undefined
      : snapshot.trains[driven.coupleWith];
  const activeCount = snapshot.trains.filter((train) => train.active !== false).length;
  if (cuts.length === 0 && other === undefined && activeCount < 2) return null;
  const moving = driven.speedLduPerS !== 0 || driven.derailSpeedLduPerS > 0;
  return (
    <div className="play-coupling" role="group" aria-label="Coupling">
      <h3>Coupling</h3>
      {other !== undefined && (
        <button
          type="button"
          data-action="play-couple"
          disabled={moving}
          onClick={() => play.couple()}
        >
          Couple to {trainName(other)}
        </button>
      )}
      {other === undefined && activeCount > 1 && (
        <p className="toolbar-hint">
          Drive up to another train until your couplers touch, then couple them here.
        </p>
      )}
      {cuts.map((cut) => (
        <button
          key={cut}
          type="button"
          data-action="play-uncouple"
          data-uncouple-after={cut}
          disabled={moving}
          onClick={() => play.uncouple(cut)}
        >
          Uncouple between cars {cut} and {cut + 1}
        </button>
      ))}
      {moving && cuts.length > 0 && (
        <p className="toolbar-hint">Stop the train to uncouple its cars.</p>
      )}
    </div>
  );
}

export function PlayPanel({ editor, play, runningGear, returnTo, onLeave }: PlayPanelProps) {
  const snapshot = usePlaySnapshot(play);
  const editorSnapshot = useShellSnapshot(editor);
  const running = snapshot.status === "running";
  const onRails = editorSnapshot.trains.filter((train) => train.onRails).length;
  return (
    <section
      className="inspector play-panel"
      aria-label="Play"
      data-play-status={snapshot.status}
      data-autopilot={snapshot.autopilot}
      data-play-missing={snapshot.missing ?? ""}
      data-speed={snapshot.speedLduPerS.toFixed(1)}
      data-direction={snapshot.direction}
      data-derail-speed={snapshot.derailSpeedLduPerS}
      data-bogies-off={snapshot.bogiesOffTrack}
      data-train-x={snapshot.trainXLdu.toFixed(1)}
      data-train-z={snapshot.trainZLdu.toFixed(1)}
      data-switches={snapshot.switches.map((s) => (s.branch ? "d" : "s")).join("")}
      data-tick={snapshot.tick}
      data-trains={
        running ? snapshot.trains.filter((train) => train.active !== false).length : onRails
      }
      data-driven={snapshot.driven}
    >
      <h2>Play</h2>
      {(snapshot.status === "waiting" || snapshot.status === "loading") && (
        <p className="toolbar-hint" aria-live="polite">
          {waitingText(snapshot, editorSnapshot)}
        </p>
      )}
      {snapshot.status === "empty" && snapshot.missing !== null && (
        <div className="play-empty" role="status">
          <p className="play-empty-title">Nothing to run yet</p>
          <p>{MISSING_TEXT[snapshot.missing]}</p>
        </div>
      )}
      {snapshot.status === "error" && snapshot.error && (
        <>
          <p className="play-error" role="alert">
            The trains can&apos;t run: {snapshot.error}
          </p>
          <button
            type="button"
            className="play-primary"
            data-action="restart-play"
            disabled={editorSnapshot.status === "stopped" || editorSnapshot.status === "error"}
            onClick={() => void play.start()}
          >
            Start Play again
          </button>
        </>
      )}
      {running && (
        <div className="play-controls">
          {snapshot.routable && snapshot.trains.length > 0 && (
            <button
              type="button"
              className="play-run-all"
              data-action="run-all-trains"
              onClick={() => play.runAll()}
            >
              {snapshot.trains.filter((train) => train.active !== false).length === 1
                ? "Run on its route"
                : "Run all trains"}
            </button>
          )}
          <ul className="play-train-list" aria-label="Trains">
            {snapshot.trains
              .filter((train) => train.active !== false)
              .map((train) => (
                <li key={train.index} className="play-train-row" data-route={train.route}>
                  <button
                    type="button"
                    data-train={train.index}
                    aria-pressed={train.index === snapshot.driven}
                    title={
                      train.index === snapshot.driven
                        ? `Driving ${trainName(train)}`
                        : `Drive ${trainName(train)}`
                    }
                    onClick={() => play.chooseDriven(train.index)}
                  >
                    <span className="play-train-name">{trainName(train)}</span>
                    <span className="play-train-state">
                      {trainStateText(train, snapshot.trains)}
                    </span>
                  </button>
                  {train.renamable && (
                    <TrainRename
                      train={train.slot}
                      name={train.label}
                      named={train.named}
                      disabled={editorSnapshot.readOnly}
                      onRename={(name, eventTimeMs) =>
                        play.renameTrain(train.index, name, eventTimeMs)
                      }
                    />
                  )}
                  {snapshot.routable && train.routes.length > 0 && (
                    <label className="play-train-route-row">
                      <span
                        className="play-train-route-swatch"
                        data-colour={train.index % 4}
                        data-on={train.route !== DRIVEN_BY_HAND}
                        aria-hidden="true"
                      />
                      <select
                        className="play-train-route"
                        data-train-route={train.index}
                        aria-label={`Route for ${trainName(train)}`}
                        value={train.route}
                        disabled={train.derailSpeedLduPerS > 0}
                        onChange={(event) => play.route(train.index, Number(event.target.value))}
                      >
                        <option value={DRIVEN_BY_HAND}>Driven by hand</option>
                        {train.routes.map((route) => (
                          <option key={route.index} value={route.index}>
                            {routeName(route)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </li>
              ))}
          </ul>
          <PlayCoupling play={play} snapshot={snapshot} />
        </div>
      )}
      {running && snapshot.choosingSignals && (
        <section className="play-signals" aria-label="Railway signals">
          <h3>Railway signals</h3>
          {snapshot.signals.length === 0 ? (
            <p className="toolbar-hint">
              Place a model beside the track in Build, then return to Play to use it as a signal.
            </p>
          ) : (
            <>
              <p className="toolbar-hint">
                Choose a model beside the track, or click it in the scene. Red stops trains; green
                lets them continue.
              </p>
              <ul className="play-signal-list">
                {snapshot.signals.map((signal, order) => (
                  <li key={signal.index} data-signal-row={signal.index} data-state={signal.state}>
                    <span className="play-signal-name">
                      {order + 1}. {signal.label}
                    </span>
                    <span className="play-signal-actions">
                      <button
                        type="button"
                        data-signal-set="stop"
                        aria-pressed={signal.state === "stop"}
                        aria-label={`Set ${signal.label} ${order + 1} to stop`}
                        disabled={editorSnapshot.readOnly}
                        onClick={() => play.setSignal(signal.index, "stop")}
                      >
                        Stop
                      </button>
                      <button
                        type="button"
                        data-signal-set="go"
                        aria-pressed={signal.state === "go"}
                        aria-label={`Set ${signal.label} ${order + 1} to go`}
                        disabled={editorSnapshot.readOnly}
                        onClick={() => play.setSignal(signal.index, "go")}
                      >
                        Go
                      </button>
                      {signal.state !== "off" && (
                        <button
                          type="button"
                          data-signal-set="off"
                          aria-label={`Remove signal from ${signal.label} ${order + 1}`}
                          disabled={editorSnapshot.readOnly}
                          onClick={() => play.setSignal(signal.index, "off")}
                        >
                          Remove
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      <PlayLeaveButton play={snapshot} returnTo={returnTo} onLeave={onLeave} />
      {running && (
        <div className="play-camera" role="group" aria-label="Camera">
          <span>Camera</span>
          <div className="play-camera-modes">
            {PLAY_CAMERA_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                data-camera={mode}
                aria-pressed={snapshot.camera === mode}
                title={CAMERA_TITLES[mode]}
                onClick={() => play.setCamera(mode)}
              >
                {CAMERA_NAMES[mode]}
              </button>
            ))}
          </div>
        </div>
      )}
      {running && openEndsText(snapshot) !== null && (
        <div className="play-open-ends">
          <p data-open-ends={snapshot.openEnds}>{openEndsText(snapshot)}</p>
          <label className="play-option">
            <input
              type="checkbox"
              data-action="derail-at-open-ends"
              checked={snapshot.derailAtOpenEnds}
              onChange={(event) => play.setDerailAtOpenEnds(event.target.checked)}
            />
            Run off open ends
          </label>
        </div>
      )}
      <TrainLists editor={editor} running={running} />
      {running && <RunningGearPanel gear={runningGear} />}
    </section>
  );
}
