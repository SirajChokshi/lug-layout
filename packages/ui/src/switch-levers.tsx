import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  type ITrainPlay,
  type PlayStationView,
  type PlaySwitchView,
} from "@brr/client";
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { subscribeAccessibilityDisplay } from "./accessibility-display.ts";
import { passNavigationToCanvas } from "./canvas-navigation.ts";
import {
  followSwitchHover,
  hoverLever,
  pointerCovered,
  pointerSeen,
  pointerX,
  pointerY,
  switchPointer,
  usePointedSwitch,
} from "./pointed-switch.ts";
import { switchWay } from "./switch-way.ts";
import { placedLabel, type PlacedLabel } from "./scene-labels.tsx";
import { focusedByPointer } from "./use-editor-input.ts";
import { usePlaySnapshot } from "./use-play.ts";

const LEVER_RISE_PX = 24;
const LEVER_ARM_PX = 15;
const LEVER_BASE_RADIUS_PX = 9;
const LEVER_KNOB_RADIUS_PX = 4;
const LEVER_HIT_RADIUS_PX = 18;
const LEVER_LOCK_RADIUS_PX = 13;
const LEVER_TILT_DEGREES = 30;
const CALLOUT_GAP_PX = 18;
const CALLOUT_LINE_PX = 18;
const CALLOUT_DROP_PX = 24;
const PAIRED_RADIUS_PX = 17;
const STEM_HIT_RADIUS_PX = 4;
const CALLOUT_FLOATS = 5;
const CALLOUT_EDGE_PX = 8;
const RING_STROKE_HALF_PX = 1.5;
const RING_OUTER_PX = LEVER_LOCK_RADIUS_PX + RING_STROKE_HALF_PX;

interface LayerBox {
  left: number;
  top: number;
  width: number;
  height: number;
  hitRadius: number;
  sidePanel: Element | null;
  library: Element | null;
  panelLeft: number;
  panelTop: number;
  panelBottom: number;
  libraryRight: number;
  libraryTop: number;
  libraryBottom: number;
}

function layerBox(): LayerBox {
  return {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    hitRadius: LEVER_HIT_RADIUS_PX,
    sidePanel: null,
    library: null,
    panelLeft: 0,
    panelTop: 0,
    panelBottom: 0,
    libraryRight: 0,
    libraryTop: 0,
    libraryBottom: 0,
  };
}

function measureLayer(layer: SVGSVGElement, box: LayerBox): void {
  const rect = layer.getBoundingClientRect();
  box.left = rect.left;
  box.top = rect.top;
  box.width = rect.width;
  box.height = rect.height;
  const hit = layer.querySelector(".switch-lever-hit");
  const radius = hit ? Number.parseFloat(getComputedStyle(hit).r) : NaN;
  box.hitRadius = Number.isFinite(radius) && radius > 0 ? radius : LEVER_HIT_RADIUS_PX;
  const panel = box.sidePanel?.getBoundingClientRect();
  const panelShown = panel !== undefined && panel.width > 0 && panel.height > 0;
  box.panelLeft = panelShown ? panel.left - rect.left : rect.width;
  box.panelTop = panelShown ? panel.top - rect.top : 0;
  box.panelBottom = panelShown ? panel.bottom - rect.top : 0;
  const library = box.library?.getBoundingClientRect();
  const libraryShown = library !== undefined && library.width > 0 && library.height > 0;
  box.libraryRight = libraryShown ? library.right - rect.left : 0;
  box.libraryTop = libraryShown ? library.top - rect.top : 0;
  box.libraryBottom = libraryShown ? library.bottom - rect.top : 0;
}

function placeCallout(
  lever: SVGGElement,
  x: number,
  y: number,
  box: LayerBox,
  callouts: Float64Array,
  c: number,
): void {
  const width = callouts[c + 2] ?? 0;
  if (width <= 0) return;
  const left = callouts[c] ?? 0;
  const top = y + (callouts[c + 1] ?? 0);
  const bottom = top + (callouts[c + 3] ?? 0);
  const right =
    top < box.panelBottom && bottom > box.panelTop ? Math.min(box.width, box.panelLeft) : box.width;
  let offset = 0;
  if (x + left + width > right - CALLOUT_EDGE_PX) {
    const start =
      (top < box.libraryBottom && bottom > box.libraryTop ? box.libraryRight : 0) + CALLOUT_EDGE_PX;
    const flipped = x - CALLOUT_GAP_PX - width;
    const target = flipped >= start ? flipped : Math.max(start, right - CALLOUT_EDGE_PX - width);
    offset = target - (x + left);
  }
  callouts[c + 4] = offset;
  const callout = lever.lastElementChild;
  if (callout instanceof SVGTextElement && callout.classList.contains("switch-lever-callout")) {
    const transforms = callout.transform.baseVal;
    if (transforms.numberOfItems > 0) {
      const transform = transforms.getItem(0);
      if (transform.matrix.e !== offset) transform.setTranslate(offset, 0);
    }
  }
}

function placeLevers(
  play: ITrainPlay,
  layer: SVGSVGElement,
  count: number,
  points: Float64Array,
  placed: Array<PlacedLabel | null>,
  box: LayerBox,
  switches: ReadonlyArray<PlaySwitchView>,
  callouts: Float64Array,
): void {
  play.projectSwitches(points);
  const width = box.width;
  const height = box.height;
  const nodes = layer.children;
  const hitX = pointerX() - box.left;
  const hitY = pointerY() - box.top;
  const seen = pointerSeen();
  let hovered: number | null = null;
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
    const x = (((points[o + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width;
    const y = ((1 - (points[o + PROJECTED_NDC_Y] ?? 0)) / 2) * height;
    lever.translate.setTranslate(x, y);
    placeCallout(lever.node, x, y, box, callouts, i * CALLOUT_FLOATS);
    if (
      seen &&
      !pointerCovered() &&
      onLever(hitX - x, hitY - y, box.hitRadius, switches[i], callouts, i * CALLOUT_FLOATS)
    )
      hovered = switches[i]?.index ?? i;
  }
  hoverLever(hovered);
}

function measureCallouts(layer: SVGSVGElement, count: number, callouts: Float64Array): void {
  const nodes = layer.children;
  for (let i = 0; i < count; i++) {
    const o = i * CALLOUT_FLOATS;
    const callout = nodes[i]?.querySelector(".switch-lever-callout");
    if (!(callout instanceof SVGGraphicsElement)) {
      callouts[o + 2] = 0;
      continue;
    }
    const box = callout.getBBox();
    callouts[o] = box.x;
    callouts[o + 1] = box.y;
    callouts[o + 2] = box.width;
    callouts[o + 3] = box.height;
  }
}

function nearSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
): boolean {
  const vx = bx - ax;
  const vy = by - ay;
  const len = vx * vx + vy * vy;
  const t = len === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * vx + (py - ay) * vy) / len));
  const ox = px - (ax + t * vx);
  const oy = py - (ay + t * vy);
  return ox * ox + oy * oy <= r * r;
}

function onLever(
  dx: number,
  dy: number,
  hitRadius: number,
  view: PlaySwitchView | undefined,
  callouts: Float64Array,
  c: number,
): boolean {
  const head = dy + LEVER_RISE_PX;
  const ringed = view?.lock != null || view?.setByTrain === true;
  const reach = ringed ? Math.max(hitRadius, RING_OUTER_PX) : hitRadius;
  if (dx * dx + head * head <= reach * reach) return true;
  if (nearSegment(dx, dy, 0, 0, 0, -LEVER_RISE_PX, STEM_HIT_RADIUS_PX)) return true;
  const tilt = ((view?.branch ? LEVER_TILT_DEGREES : -LEVER_TILT_DEGREES) * Math.PI) / 180;
  const knobX = LEVER_ARM_PX * Math.sin(tilt);
  const knobY = -LEVER_RISE_PX - LEVER_ARM_PX * Math.cos(tilt);
  if (nearSegment(dx, dy, 0, -LEVER_RISE_PX, knobX, knobY, LEVER_KNOB_RADIUS_PX + 2)) return true;
  const calloutWidth = callouts[c + 2] ?? 0;
  if (calloutWidth > 0) {
    const left = (callouts[c] ?? 0) + (callouts[c + 4] ?? 0);
    const top = callouts[c + 1] ?? 0;
    if (dx >= left && dx <= left + calloutWidth && dy >= top && dy <= top + (callouts[c + 3] ?? 0))
      return true;
  }
  return false;
}

function setText(view: PlaySwitchView): string {
  return switchWay(view).toLowerCase();
}

function leverLabel(view: PlaySwitchView): string {
  const byTrain = view.setByTrain ? ", set by a train" : "";
  return `${view.label}, set ${setText(view)}${byTrain}`;
}

function leverTitle(view: PlaySwitchView): string {
  return view.lock === null
    ? `${leverLabel(view)}. Click to throw it.`
    : `${leverLabel(view)}. ${view.lock.why}. ${view.lock.unlock}.`;
}

function Lever({
  play,
  view,
  paired,
}: {
  readonly play: ITrainPlay;
  readonly view: PlaySwitchView;
  readonly paired: boolean;
}) {
  const throwIt = (): void => play.throwSwitch(view.index);
  const onKeyDown = (event: KeyboardEvent<SVGGElement>): void => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.key === " " && focusedByPointer(event.currentTarget)) return;
    event.preventDefault();
    throwIt();
  };
  return (
    <g
      className="switch-lever"
      data-switch={view.index}
      data-locked={view.lock !== null}
      data-refused={view.refused}
      data-set-by-train={view.setByTrain}
      data-paired={paired}
      role="button"
      tabIndex={0}
      aria-pressed={view.branch !== null}
      aria-label={view.lock === null ? leverLabel(view) : leverTitle(view)}
      transform="translate(0 0)"
      visibility="hidden"
      onClick={throwIt}
      onKeyDown={onKeyDown}
      {...switchPointer(view.index)}
    >
      <title>{leverTitle(view)}</title>
      {paired && <circle className="switch-lever-pair" cy={-LEVER_RISE_PX} r={PAIRED_RADIUS_PX} />}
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
        transform={`translate(0 ${-LEVER_RISE_PX}) rotate(${view.branch ? LEVER_TILT_DEGREES : -LEVER_TILT_DEGREES})`}
      >
        <circle className="switch-lever-hit" />
        <circle className="switch-lever-base" r={LEVER_BASE_RADIUS_PX} />
        <line className="switch-lever-arm" y2={-LEVER_ARM_PX} />
        <circle className="switch-lever-knob" cy={-LEVER_ARM_PX} r={LEVER_KNOB_RADIUS_PX} />
      </g>
      <text className="switch-lever-number" y={-LEVER_RISE_PX}>
        {view.index + 1}
      </text>
      {view.lock !== null && (
        <circle className="switch-lever-lock" cy={-LEVER_RISE_PX} r={LEVER_LOCK_RADIUS_PX} />
      )}
      {view.refused && view.lock !== null && (
        <text
          className="switch-lever-callout"
          x={CALLOUT_GAP_PX}
          y={CALLOUT_DROP_PX}
          transform="translate(0 0)"
        >
          <tspan x={CALLOUT_GAP_PX}>{view.lock.why}</tspan>
          <tspan x={CALLOUT_GAP_PX} dy={CALLOUT_LINE_PX}>
            {view.lock.unlock}
          </tspan>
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

function placeStations(
  play: ITrainPlay,
  layer: SVGSVGElement,
  count: number,
  points: Float64Array,
  placed: Array<PlacedLabel | null>,
  box: LayerBox,
): void {
  play.projectStations(points);
  const nodes = layer.children;
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    let mark = placed[i] ?? null;
    if (mark?.node !== node) {
      mark = placedLabel(node);
      placed[i] = mark;
    }
    if (!mark) continue;
    const o = i * PROJECTION_FLOATS;
    const visible = points[o + PROJECTED_IN_VIEW] === 1;
    if ((mark.node.getAttribute("visibility") === "visible") !== visible) {
      mark.node.setAttribute("visibility", visible ? "visible" : "hidden");
    }
    if (!visible) continue;
    mark.translate.setTranslate(
      (((points[o + PROJECTED_NDC_X] ?? 0) + 1) / 2) * box.width,
      ((1 - (points[o + PROJECTED_NDC_Y] ?? 0)) / 2) * box.height,
    );
  }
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
    const box = layerBox();
    measureLayer(layer, box);
    const resized = new ResizeObserver(() => measureLayer(layer, box));
    resized.observe(layer);
    let frame = 0;
    const tick = (): void => {
      placeStations(play, layer, count, points, placed, box);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
    };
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
  const pointed = usePointedSwitch();
  const layerRef = useRef<SVGSVGElement>(null);
  const count = status === "running" ? switches.length : 0;
  const switchesRef = useRef(switches);
  const calloutsRef = useRef(new Float64Array(0));
  const boxRef = useRef<LayerBox | null>(null);
  useEffect(() => {
    switchesRef.current = switches;
  }, [switches]);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const shown = status === "running" ? switches.length : 0;
    if (!layer || shown === 0) return;
    if (calloutsRef.current.length !== shown * CALLOUT_FLOATS)
      calloutsRef.current = new Float64Array(shown * CALLOUT_FLOATS);
    const callouts = calloutsRef.current;
    const measure = (): void => {
      measureCallouts(layer, shown, callouts);
      const box = boxRef.current;
      if (!box) return;
      measureLayer(layer, box);
      for (let i = 0; i < shown; i++) {
        const lever = placedLabel(layer.children[i]);
        if (lever)
          placeCallout(
            lever.node,
            lever.translate.matrix.e,
            lever.translate.matrix.f,
            box,
            callouts,
            i * CALLOUT_FLOATS,
          );
      }
    };
    measure();
    document.fonts.addEventListener("loadingdone", measure);
    const unsubscribe = subscribeAccessibilityDisplay(measure);
    return () => {
      document.fonts.removeEventListener("loadingdone", measure);
      unsubscribe();
    };
  }, [status, switches]);
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || count === 0) return;
    const points = new Float64Array(count * PROJECTION_FLOATS);
    const placed: Array<PlacedLabel | null> = [];
    const callouts = calloutsRef.current;
    const box = layerBox();
    boxRef.current = box;
    const editor = layer.closest(".editor");
    box.sidePanel = editor?.querySelector(".side-panel") ?? null;
    box.library = editor?.querySelector(".library") ?? null;
    measureLayer(layer, box);
    const resized = new ResizeObserver(() => measureLayer(layer, box));
    resized.observe(layer);
    if (box.sidePanel) resized.observe(box.sidePanel);
    if (box.library) resized.observe(box.library);
    const remeasure = (): void => measureLayer(layer, box);
    window.addEventListener("resize", remeasure);
    let frame = 0;
    const unfollow = followSwitchHover();
    const releaseNavigation = passNavigationToCanvas(layer);
    const tick = (): void => {
      placeLevers(play, layer, count, points, placed, box, switchesRef.current, callouts);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      boxRef.current = null;
      cancelAnimationFrame(frame);
      resized.disconnect();
      window.removeEventListener("resize", remeasure);
      unfollow();
      releaseNavigation();
    };
  }, [play, count]);
  if (count === 0) return null;
  return (
    <svg className="switch-levers" ref={layerRef} role="group" aria-label="Switch levers">
      {switches.map((view) => (
        <Lever key={view.index} play={play} view={view} paired={pointed === view.index} />
      ))}
    </svg>
  );
}
