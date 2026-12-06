import {
  PLAY_CAMERA_MODES,
  PLAY_THROTTLE_STEP_LDU_PER_S,
  STUD_LDU,
  type EditorSnapshot,
  type IEditor,
  type IRunningGear,
  type ITrainPlay,
  type PlayCameraMode,
  type PlayMissing,
  type PlaySnapshot,
  type PlayTrainView,
  type ShellMode,
} from "@brr/client";
import { shortcutText } from "./keys.tsx";
import { RunningGearPanel } from "./running-gear-panel.tsx";
import { trainName } from "./train-tags.tsx";
import { useEditorSnapshot } from "./use-editor.ts";
import { usePlaySnapshot } from "./use-play.ts";

const MODE_NAMES: Readonly<Record<ShellMode, string>> = {
  build: "Build",
  plan: "Plan",
  play: "Play",
};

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

function heldText(train: number | null, label: string | null): string {
  return train === null ? `held by ${label ?? "a train"}` : `held by train ${train + 1}`;
}

const AT_THE_END = "at the end of the line";

function atTheEnd(train: PlayTrainView | undefined): boolean {
  return train !== undefined && train.endAhead && train.speedLduPerS === 0;
}

function motionText(snapshot: PlaySnapshot): string {
  if (snapshot.derailSpeedLduPerS > 0) return "derailed";
  const driven = snapshot.trains[snapshot.driven];
  if (snapshot.speedLduPerS === 0) {
    if (atTheEnd(driven)) return AT_THE_END;
    if (snapshot.targetLduPerS === 0) return "stopped";
    if (snapshot.heldBy === null) return "starting";
    return heldText(driven?.heldByTrain ?? null, snapshot.heldBy);
  }
  const direction = snapshot.direction < 0 ? "backward" : "forward";
  if (driven?.endAhead && !snapshot.derailAtOpenEnds) {
    return `studs/s ${direction}, braking for the end of the line`;
  }
  return `studs/s ${direction}`;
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

function trainStateText(train: PlayTrainView): string {
  if (train.derailSpeedLduPerS > 0) return "derailed";
  if (atTheEnd(train)) return AT_THE_END;
  if (train.blockedBy !== null && train.speedLduPerS === 0) return `stopped at ${train.blockedBy}`;
  if (train.heldBy !== null && train.speedLduPerS === 0) {
    return heldText(train.heldByTrain, train.heldBy);
  }
  if (train.speedLduPerS === 0) return "stopped";
  return `${studsPerSecond(train.speedLduPerS)} studs/s`;
}

function waitingText(snapshot: PlaySnapshot, editor: EditorSnapshot): string {
  if (snapshot.status === "loading") return "Setting the trains on the rails…";
  return editor.studChecks > 0 ? "Checking studs before the trains run…" : "Opening the world…";
}

interface PlayPanelProps {
  readonly editor: IEditor;
  readonly play: ITrainPlay;
  readonly runningGear: IRunningGear;
  readonly returnTo: ShellMode;
  readonly onLeave: () => void;
}

function TrainLists({ editor, running }: { readonly editor: IEditor; readonly running: boolean }) {
  const { trains, notRunning } = useEditorSnapshot(editor);
  const listed = trains.flatMap((train, index) =>
    running && train.onRails ? [] : [{ train, index }],
  );
  return (
    <>
      {listed.length > 0 && (
        <ul className="play-trains" aria-label="Trains on the rails">
          {listed.map(({ train, index }) => (
            <li key={index} data-on-rails={train.onRails}>
              {train.label}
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
              <span className="play-error"> — won&apos;t run on the rails: {model.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function PlayPanel({ editor, play, runningGear, returnTo, onLeave }: PlayPanelProps) {
  const snapshot = usePlaySnapshot(play);
  const editorSnapshot = useEditorSnapshot(editor);
  const running = snapshot.status === "running";
  const derailed = snapshot.derailSpeedLduPerS > 0;
  const moving = snapshot.targetLduPerS !== 0 || snapshot.speedLduPerS !== 0;
  const max = snapshot.maxSpeedLduPerS;
  const onRails = editorSnapshot.trains.filter((train) => train.onRails).length;
  const leaveText = running
    ? `Leave play (${shortcutText("play")})`
    : `Back to ${MODE_NAMES[returnTo]} (${shortcutText("play")})`;
  return (
    <section
      className="inspector play-panel"
      aria-label="Play"
      data-play-status={snapshot.status}
      data-play-missing={snapshot.missing ?? ""}
      data-speed={snapshot.speedLduPerS.toFixed(1)}
      data-direction={snapshot.direction}
      data-derail-speed={snapshot.derailSpeedLduPerS}
      data-bogies-off={snapshot.bogiesOffTrack}
      data-train-x={snapshot.trainXLdu.toFixed(1)}
      data-train-z={snapshot.trainZLdu.toFixed(1)}
      data-switches={snapshot.switches.map((s) => (s.diverging ? "d" : "s")).join("")}
      data-tick={snapshot.tick}
      data-trains={running ? snapshot.trains.length : onRails}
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
        <p className="play-error" role="alert">
          The trains can&apos;t run: {snapshot.error}
        </p>
      )}
      {running && (
        <div className="play-controls">
          <ul className="play-train-list" aria-label="Trains">
            {snapshot.trains.map((train) => (
              <li key={train.index}>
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
                  <span className="play-train-state">{trainStateText(train)}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="play-speedometer" aria-live="polite">
            <span className="play-speed">{studsPerSecond(snapshot.speedLduPerS)}</span>
            <span className="play-motion">{motionText(snapshot)}</span>
          </p>
          {pullAwayText(snapshot) !== null && (
            <p className="play-end-of-line" role="status">
              {pullAwayText(snapshot)}
            </p>
          )}
          {snapshot.derailSpeedLduPerS > 0 && (
            <div className="play-derailed" role="alert">
              <span>Derailed at {studsPerSecond(snapshot.derailSpeedLduPerS)} studs/s</span>
              <button type="button" data-action="rerail" onClick={() => play.rerail()}>
                Rerail ({shortcutText("rerail")})
              </button>
            </div>
          )}
          <label className="play-throttle">
            <span>Throttle</span>
            <input
              type="range"
              min={-max}
              max={max}
              step={PLAY_THROTTLE_STEP_LDU_PER_S / 2}
              value={snapshot.targetLduPerS}
              disabled={derailed}
              onChange={(event) => play.drive(Number(event.target.value))}
            />
          </label>
          <div className="play-drive">
            <button type="button" disabled={derailed} onClick={() => play.drive(-max / 2)}>
              Back
            </button>
            <button
              type="button"
              className="play-stop"
              disabled={derailed || !moving}
              onClick={() => play.drive(0)}
            >
              Stop ({shortcutText("stop-train")})
            </button>
            <button type="button" disabled={derailed} onClick={() => play.drive(max / 2)}>
              Forward
            </button>
          </div>
        </div>
      )}
      <button
        type="button"
        className={running ? undefined : "play-primary"}
        data-action="stop-play"
        disabled={snapshot.status === "loading"}
        onClick={onLeave}
      >
        {leaveText}
      </button>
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
      {running && snapshot.notice && <p className="play-error">{snapshot.notice}</p>}
      <TrainLists editor={editor} running={running} />
      {running && <RunningGearPanel gear={runningGear} />}
    </section>
  );
}
