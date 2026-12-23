import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  type ITrainPlay,
  type PlayStationView,
  type PlaySwitchView,
} from "@brr/client";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { placedLabel, type PlacedLabel } from "./scene-labels.tsx";
import { usePlaySnapshot } from "./use-play.ts";

const LEVER_RISE_PX = 24;
const LEVER_ARM_PX = 15;
const LEVER_BASE_RADIUS_PX = 9;
const LEVER_KNOB_RADIUS_PX = 4;
const LEVER_HIT_RADIUS_PX = 18;
const LEVER_LOCK_RADIUS_PX = 13;
const LEVER_TILT_DEGREES = 30;
const CALLOUT_GAP_PX = 18;

function placeLevers(
  play: ITrainPlay,
  layer: SVGSVGElement,
  count: number,
  points: Float64Array,
  placed: Array<PlacedLabel | null>,
  project: (out: Float64Array) => void = (out) => play.projectSwitches(out),
): void {
  project(points);
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  const nodes = layer.children;
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    let lever = placed[i] ?? null;
    if (lever?.node !== node) {
      lever = placedLabel(node);
      placed[i] = lever;
    }
    if (!lever) continue;
    const o = i * PROJECTION_FLOATS;
    const visible = points[o + PROJECTED_IN_VIEW] === 1;
    if ((lever.node.getAttribute("visibility") === "visible") !== visible) {
      lever.node.setAttribute("visibility", visible ? "visible" : "hidden");
    }
    if (!visible) continue;
    lever.translate.setTranslate(
      (((points[o + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width,
      ((1 - (points[o + PROJECTED_NDC_Y] ?? 0)) / 2) * height,
    );
  }
}

function setText(view: PlaySwitchView): string {
  return view.diverging ? "branching" : "straight";
}

function leverLabel(view: PlaySwitchView): string {
  const locked = view.lockedBy === null ? "" : `, locked while ${view.lockedBy} is on it`;
  const byTrain = view.setByTrain ? ", set by a train" : "";
  return `${view.label}, set ${setText(view)}${byTrain}${locked}`;
}

function Lever({ play, view }: { readonly play: ITrainPlay; readonly view: PlaySwitchView }) {
  const throwIt = (): void => play.throwSwitch(view.index);
  const onKeyDown = (event: KeyboardEvent<SVGGElement>): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    throwIt();
  };
  return (
    <g
      className="switch-lever"
      data-switch={view.index}
      data-locked={view.lockedBy !== null}
      data-refused={view.refused}
      data-set-by-train={view.setByTrain}
      role="button"
      tabIndex={0}
      aria-pressed={view.diverging}
      aria-label={leverLabel(view)}
      transform="translate(0 0)"
      visibility="hidden"
      onClick={throwIt}
      onKeyDown={onKeyDown}
    >
      <title>
        {view.lockedBy === null
          ? `${leverLabel(view)}. Click to throw it.`
          : `${leverLabel(view)}. It can be thrown once the train has left it.`}
      </title>
      <circle className="switch-lever-hit" cy={-LEVER_RISE_PX} r={LEVER_HIT_RADIUS_PX} />
      <line className="switch-lever-stem" y2={-LEVER_RISE_PX} />
      {view.setByTrain && (
        <circle
          key={setText(view)}
          className="switch-lever-pulse"
          cy={-LEVER_RISE_PX}
          r={LEVER_LOCK_RADIUS_PX}
        />
      )}
      <g
        transform={`translate(0 ${-LEVER_RISE_PX}) rotate(${view.diverging ? LEVER_TILT_DEGREES : -LEVER_TILT_DEGREES})`}
      >
        <circle className="switch-lever-hit" />
        <circle className="switch-lever-base" r={LEVER_BASE_RADIUS_PX} />
        <line className="switch-lever-arm" y2={-LEVER_ARM_PX} />
        <circle className="switch-lever-knob" cy={-LEVER_ARM_PX} r={LEVER_KNOB_RADIUS_PX} />
      </g>
      {view.lockedBy !== null && (
        <circle className="switch-lever-lock" cy={-LEVER_RISE_PX} r={LEVER_LOCK_RADIUS_PX} />
      )}
      {view.refused && view.lockedBy !== null && (
        <text className="switch-lever-callout" x={CALLOUT_GAP_PX} y={-LEVER_RISE_PX}>
          Locked while {view.lockedBy} is on it
        </text>
      )}
    </g>
  );
}

const STATION_WIDTH_PX = 24;
const STATION_HEIGHT_PX = 24;

function StationMark({
  play,
  view,
}: {
  readonly play: ITrainPlay;
  readonly view: PlayStationView;
}) {
  const remove = (): void => play.removeStation(view.index);
  const onKeyDown = (event: KeyboardEvent<SVGGElement>): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    remove();
  };
  return (
    <g
      className="station-mark"
      data-station={view.index}
      role="button"
      tabIndex={0}
      aria-label={`Station ${view.index + 1}`}
      transform="translate(0 0)"
      visibility="hidden"
      onClick={remove}
      onKeyDown={onKeyDown}
    >
      <title>{`Station ${view.index + 1}. Click to remove it.`}</title>
      <line className="switch-lever-stem" y2={-LEVER_RISE_PX} />
      <rect
        className="station-mark-board"
        x={-STATION_WIDTH_PX / 2}
        y={-LEVER_RISE_PX - STATION_HEIGHT_PX / 2}
        width={STATION_WIDTH_PX}
        height={STATION_HEIGHT_PX}
        rx={3}
      />
      <text className="station-mark-label" y={-LEVER_RISE_PX}>
        {view.index + 1}
      </text>
    </g>
  );
}

export function StationMarks({ play }: { readonly play: ITrainPlay }) {
  const { status, stations } = usePlaySnapshot(play);
  const layerRef = useRef<SVGSVGElement>(null);
  const count = status === "running" ? stations.length : 0;
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || count === 0) return;
    const points = new Float64Array(count * PROJECTION_FLOATS);
    const placed: Array<PlacedLabel | null> = [];
    const project = (out: Float64Array): void => play.projectStations(out);
    let frame = 0;
    const tick = (): void => {
      placeLevers(play, layer, count, points, placed, project);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [play, count]);
  if (count === 0) return null;
  return (
    <svg className="switch-levers" ref={layerRef} role="group" aria-label="Stations">
      {stations.map((view) =>
        view.gone ? (
          <g key={view.id} data-station-gone={view.id} visibility="hidden" />
        ) : (
          <StationMark key={view.id} play={play} view={view} />
        ),
      )}
    </svg>
  );
}

export function SwitchLevers({ play }: { readonly play: ITrainPlay }) {
  const { status, switches } = usePlaySnapshot(play);
  const layerRef = useRef<SVGSVGElement>(null);
  const count = status === "running" ? switches.length : 0;
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || count === 0) return;
    const points = new Float64Array(count * PROJECTION_FLOATS);
    const placed: Array<PlacedLabel | null> = [];
    let frame = 0;
    const tick = (): void => {
      placeLevers(play, layer, count, points, placed);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [play, count]);
  if (count === 0) return null;
  return (
    <svg className="switch-levers" ref={layerRef} role="group" aria-label="Switch levers">
      {switches.map((view) => (
        <Lever key={view.index} play={play} view={view} />
      ))}
    </svg>
  );
}
