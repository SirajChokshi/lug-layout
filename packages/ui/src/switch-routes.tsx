import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  type ISwitchRoutes,
  type SwitchRoutesView,
} from "@brr/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { KeptPoints } from "./kept-points.ts";

const MIN_LEG_PX = 28;
const ARROW_PATH = "M 2 0 L -9 -6 L -9 6 Z";
const BAR_HALF_PX = 6;
const RADIANS_TO_DEGREES = 180 / Math.PI;

interface LegNodes {
  readonly group: SVGGElement;
  readonly halo: SVGPolylineElement;
  readonly line: SVGPolylineElement;
  readonly translate: SVGTransform;
  readonly rotate: SVGTransform;
}

function legNodes(node: Element | undefined): LegNodes | null {
  if (!(node instanceof SVGGElement)) return null;
  const [halo, line, end] = node.children;
  if (!(halo instanceof SVGPolylineElement) || !(line instanceof SVGPolylineElement)) return null;
  if (!(end instanceof SVGGElement) || end.transform.baseVal.numberOfItems < 2) return null;
  return {
    group: node,
    halo,
    line,
    translate: end.transform.baseVal.getItem(0),
    rotate: end.transform.baseVal.getItem(1),
  };
}

function setVisible(node: SVGGElement, visible: boolean): void {
  if ((node.getAttribute("visibility") === "visible") === visible) return;
  node.setAttribute("visibility", visible ? "visible" : "hidden");
}

function screenX(points: Float64Array, p: number, width: number): number {
  return (((points[p * PROJECTION_FLOATS + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width;
}

function screenY(points: Float64Array, p: number, height: number): number {
  return ((1 - (points[p * PROJECTION_FLOATS + PROJECTED_NDC_Y] ?? 0)) / 2) * height;
}

function placeLegs(
  layer: SVGSVGElement,
  routes: ISwitchRoutes,
  view: SwitchRoutesView,
  points: Float64Array,
  nodes: Array<LegNodes | null>,
  kept: KeptPoints,
): void {
  routes.project(points);
  const width = layer.clientWidth;
  const height = layer.clientHeight;
  const groups = layer.children;
  kept.resize(width, height);
  for (let l = 0; l < view.legs.length; l++) {
    const leg = view.legs[l];
    let n = nodes[l] ?? null;
    if (n?.group !== groups[l]) {
      n = legNodes(groups[l]);
      nodes[l] = n;
    }
    if (!leg || !n) continue;
    const from = leg.first * PROJECTION_FLOATS;
    const to = from + leg.count * PROJECTION_FLOATS;
    if (!kept.moved(l, n.group, points, from, to)) continue;
    let inView = true;
    let lengthPx = 0;
    for (let k = 0; k < leg.count; k++) {
      const p = leg.first + k;
      if (points[p * PROJECTION_FLOATS + PROJECTED_IN_VIEW] !== 1) inView = false;
      if (k > 0) {
        lengthPx += Math.hypot(
          screenX(points, p, width) - screenX(points, p - 1, width),
          screenY(points, p, height) - screenY(points, p - 1, height),
        );
      }
    }
    const visible = inView && lengthPx >= MIN_LEG_PX;
    setVisible(n.group, visible);
    if (!visible) continue;
    const halo = n.halo.points;
    const line = n.line.points;
    for (let k = 0; k < leg.count && k < line.numberOfItems; k++) {
      const x = screenX(points, leg.first + k, width);
      const y = screenY(points, leg.first + k, height);
      const onLine = line.getItem(k);
      onLine.x = x;
      onLine.y = y;
      const onHalo = halo.getItem(k);
      onHalo.x = x;
      onHalo.y = y;
    }
    const last = leg.first + leg.count - 1;
    const x = screenX(points, last, width);
    const y = screenY(points, last, height);
    const angle = Math.atan2(
      y - screenY(points, last - 1, height),
      x - screenX(points, last - 1, width),
    );
    n.translate.setTranslate(x, y);
    n.rotate.setRotate(angle * RADIANS_TO_DEGREES, 0, 0);
  }
}

function zeroPoints(count: number): string {
  return Array.from({ length: count }, () => "0,0").join(" ");
}

export function SwitchRoutes({ routes }: { readonly routes: ISwitchRoutes }) {
  const view = useSyncExternalStore(
    (listener) => routes.subscribe(listener),
    () => routes.view(),
  );
  const layerRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || view.legs.length === 0) return;
    const points = new Float64Array(view.points * PROJECTION_FLOATS);
    const nodes: Array<LegNodes | null> = [];
    const kept = new KeptPoints(points.length);
    let frame = 0;
    const tick = (): void => {
      placeLegs(layer, routes, view, points, nodes, kept);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [routes, view]);
  if (view.legs.length === 0) return null;
  return (
    <svg className="switch-routes" ref={layerRef} aria-hidden="true">
      {view.legs.map((leg) => (
        <g
          key={`${leg.switchIndex}:${leg.leg}`}
          className="switch-route"
          data-switch={leg.switchIndex}
          data-leg={leg.leg}
          data-set={leg.set}
          visibility="hidden"
        >
          <polyline className="switch-route-halo" points={zeroPoints(leg.count)} />
          <polyline className="switch-route-line" points={zeroPoints(leg.count)} />
          <g className="switch-route-end" transform="translate(0 0) rotate(0)">
            {leg.set ? (
              <path d={ARROW_PATH} />
            ) : (
              <line x1={0} y1={-BAR_HALF_PX} x2={0} y2={BAR_HALF_PX} />
            )}
          </g>
        </g>
      ))}
    </svg>
  );
}
