import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  STUD_LDU,
  type ITrainPlay,
  type PlayRouteLines,
  type PlayTrainView,
} from "@brr/client";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useAccessibilityDisplay } from "./accessibility-display.ts";
import { passNavigationToCanvas } from "./canvas-navigation.ts";
import { placedLabel, type PlacedLabel } from "./scene-labels.tsx";
import { usePlaySnapshot } from "./use-play.ts";

const TAG_RISE_PX = 34;
const DRIVEN_POINTER_PX = 10;
const DRIVEN_BADGE_PADDING_X = 10;
const TAG_LABEL_CHARACTERS = 26;
const TAG_HIT_MIN_PX = 28;
const TAG_HIT_PADDING_PX = 6;

const orderedNodes: Array<Element | undefined> = [];

function tagNodes(layer: SVGSVGElement, count: number): ReadonlyArray<Element | undefined> {
  orderedNodes.length = count;
  orderedNodes.fill(undefined);
  const children = layer.children;
  for (let c = 0; c < children.length; c++) {
    const node = children[c];
    if (!node) continue;
    const index = Number(node.getAttribute("data-train"));
    if (index >= 0 && index < count) orderedNodes[index] = node;
  }
  return orderedNodes;
}

function placeTags(
  play: ITrainPlay,
  layer: SVGSVGElement,
  count: number,
  points: Float64Array,
  placed: Array<PlacedLabel | null>,
): void {
  play.projectTrains(points);
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  const nodes = tagNodes(layer, count);
  for (let i = 0; i < count; i++) {
    let tag = placed[i] ?? null;
    if (tag?.node !== nodes[i]) {
      tag = placedLabel(nodes[i]);
      placed[i] = tag;
    }
    if (!tag) continue;
    const o = i * PROJECTION_FLOATS;
    const visible = points[o + PROJECTED_IN_VIEW] === 1;
    if ((tag.node.getAttribute("visibility") === "visible") !== visible) {
      tag.node.setAttribute("visibility", visible ? "visible" : "hidden");
    }
    if (!visible) continue;
    tag.translate.setTranslate(
      (((points[o + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width,
      ((1 - (points[o + PROJECTED_NDC_Y] ?? 0)) / 2) * height - TAG_RISE_PX,
    );
  }
}

export function trainName(train: PlayTrainView): string {
  return train.named ? train.label : `${train.index + 1} · ${train.label}`;
}

function shortName(train: PlayTrainView): string {
  const name = trainName(train);
  return name.length > TAG_LABEL_CHARACTERS ? `${name.slice(0, TAG_LABEL_CHARACTERS - 1)}…` : name;
}

function speedText(train: PlayTrainView): string {
  return (Math.abs(train.speedLduPerS) / STUD_LDU).toFixed(1);
}

function Tag({
  play,
  train,
  driven,
}: {
  readonly play: ITrainPlay;
  readonly train: PlayTrainView;
  readonly driven: boolean;
}) {
  const textRef = useRef<SVGTextElement>(null);
  const hitRef = useRef<SVGRectElement>(null);
  const pointerRef = useRef<SVGPathElement>(null);
  const name = shortName(train);
  const speed = speedText(train);
  const label = driven ? `Driving · ${name} · ${speed}` : `${name} · ${speed}`;
  useAccessibilityDisplay();
  useLayoutEffect(() => {
    const text = textRef.current;
    const hit = hitRef.current;
    if (!text || !hit) return;
    const box = text.getBBox();
    const padding = driven ? DRIVEN_BADGE_PADDING_X : TAG_HIT_PADDING_PX;
    const height = Math.max(box.height + 2 * TAG_HIT_PADDING_PX, TAG_HIT_MIN_PX);
    const bottom = box.y + box.height / 2 + height / 2;
    hit.setAttribute("x", String(box.x - padding));
    hit.setAttribute("y", String(box.y + box.height / 2 - height / 2));
    hit.setAttribute("width", String(box.width + 2 * padding));
    hit.setAttribute("height", String(height));
    pointerRef.current?.setAttribute(
      "d",
      `M${-DRIVEN_POINTER_PX} ${bottom}L0 ${bottom + DRIVEN_POINTER_PX}L${DRIVEN_POINTER_PX} ${bottom}Z`,
    );
  });
  return (
    <g
      className="train-tag"
      data-train={train.index}
      data-driven={driven}
      role="button"
      tabIndex={-1}
      aria-label={driven ? `Driving ${trainName(train)}` : `Drive ${trainName(train)}`}
      transform="translate(0 0)"
      visibility="hidden"
      onClick={() => play.chooseDriven(train.index)}
    >
      <title>{driven ? `Driving ${trainName(train)}` : `Click to drive ${trainName(train)}`}</title>
      <rect ref={hitRef} className="train-tag-hit" rx={driven ? 6 : 0} />
      {driven && <path ref={pointerRef} className="train-tag-pointer" />}
      <text ref={textRef} className="train-tag-text" textAnchor="middle">
        {label}
      </text>
    </g>
  );
}

const ROUTE_COLOURS = 4;

function placeRouteLines(
  play: ITrainPlay,
  layer: SVGSVGElement,
  routes: PlayRouteLines,
  points: Float64Array,
): void {
  play.projectRouteLines(points);
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  const nodes = layer.children;
  for (let l = 0; l < routes.lines.length; l++) {
    const line = routes.lines[l];
    const node = nodes[l];
    if (!line || !(node instanceof SVGPolylineElement)) continue;
    let visible = true;
    for (let k = 0; k < line.count; k++) {
      const o = (line.first + k) * PROJECTION_FLOATS;
      if (points[o + PROJECTED_IN_VIEW] !== 1) visible = false;
      const at = node.points.getItem(k);
      at.x = (((points[o + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width;
      at.y = ((1 - (points[o + PROJECTED_NDC_Y] ?? 0)) / 2) * height;
    }
    const shown = visible ? "visible" : "hidden";
    if (node.getAttribute("visibility") !== shown) node.setAttribute("visibility", shown);
  }
}

function TrainRoutes({ play }: { readonly play: ITrainPlay }) {
  const routes = play.routeLines();
  const layerRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || routes.lines.length === 0) return;
    const points = new Float64Array(routes.points * PROJECTION_FLOATS);
    let frame = 0;
    const tick = (): void => {
      placeRouteLines(play, layer, routes, points);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [play, routes]);
  if (routes.lines.length === 0) return null;
  return (
    <svg className="train-routes" ref={layerRef} aria-hidden="true">
      {routes.lines.map((line) => (
        <polyline
          key={line.first}
          className="train-route-line"
          data-train={line.train}
          data-colour={line.train % ROUTE_COLOURS}
          points={Array.from({ length: line.count }, () => "0,0").join(" ")}
          visibility="hidden"
        />
      ))}
    </svg>
  );
}

export function TrainTags({ play }: { readonly play: ITrainPlay }) {
  const { status, trains, driven } = usePlaySnapshot(play);
  const layerRef = useRef<SVGSVGElement>(null);
  const count = status === "running" ? trains.length : 0;
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || count === 0) return;
    const points = new Float64Array(count * PROJECTION_FLOATS);
    const placed: Array<PlacedLabel | null> = [];
    let frame = 0;
    const tick = (): void => {
      placeTags(play, layer, count, points, placed);
      frame = requestAnimationFrame(tick);
    };
    tick();
    const releaseNavigation = passNavigationToCanvas(layer);
    return () => {
      cancelAnimationFrame(frame);
      releaseNavigation();
    };
  }, [play, count]);
  if (count === 0) return null;
  return (
    <>
      <TrainRoutes play={play} />
      <svg className="train-tags" ref={layerRef} role="group" aria-label="Trains on the table">
        {trains
          .toSorted((a, b) => Number(a.index === driven) - Number(b.index === driven))
          .map((train) => (
            <Tag key={train.index} play={play} train={train} driven={train.index === driven} />
          ))}
      </svg>
    </>
  );
}
