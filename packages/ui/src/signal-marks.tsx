import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  type ITrainPlay,
} from "@brr/client";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { placedLabel, type PlacedLabel } from "./scene-labels.tsx";
import { usePlaySnapshot } from "./use-play.ts";

const SIGNAL_RISE_PX = 30;
const SIGNAL_RADIUS_PX = 11;

export function SignalMarks({ play }: { readonly play: ITrainPlay }) {
  const { status, signals, choosingSignals } = usePlaySnapshot(play);
  const layerRef = useRef<SVGSVGElement>(null);
  const count = status === "running" ? signals.length : 0;
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || count === 0) return;
    const points = new Float64Array(count * PROJECTION_FLOATS);
    const placed: Array<PlacedLabel | null> = [];
    let rect = layer.getBoundingClientRect();
    const resized = new ResizeObserver(() => {
      rect = layer.getBoundingClientRect();
    });
    resized.observe(layer);
    let frame = 0;
    const tick = (): void => {
      play.projectSignals(points);
      const current = play.snapshot();
      for (let i = 0; i < count; i++) {
        const node = layer.children[i];
        let mark = placed[i] ?? null;
        if (mark?.node !== node) {
          mark = placedLabel(node);
          placed[i] = mark;
        }
        if (!mark) continue;
        const o = i * PROJECTION_FLOATS;
        const view = current.signals[i];
        const shown =
          points[o + PROJECTED_IN_VIEW] === 1 &&
          view !== undefined &&
          (view.state !== "off" || current.choosingSignals);
        const visibility = shown ? "visible" : "hidden";
        if (mark.node.getAttribute("visibility") !== visibility) {
          mark.node.setAttribute("visibility", visibility);
        }
        if (shown) {
          mark.translate.setTranslate(
            (((points[o + PROJECTED_NDC_X] ?? 0) + 1) / 2) * rect.width,
            ((1 - (points[o + PROJECTED_NDC_Y] ?? 0)) / 2) * rect.height,
          );
        }
      }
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
    <svg className="switch-levers" ref={layerRef} role="group" aria-label="Signal lights">
      {signals.map((view, order) => {
        const next = view.state === "stop" ? "go" : "stop";
        const state =
          view.state === "stop" ? "red, stop" : view.state === "go" ? "green, go" : "not a signal";
        const label = `${view.label} ${order + 1}: ${state}. Click to set to ${next}.`;
        const toggle = (): void => play.setSignal(view.index, next);
        const onKeyDown = (event: KeyboardEvent<SVGGElement>): void => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          toggle();
        };
        const shown = view.state !== "off" || choosingSignals;
        return (
          <g
            key={view.index}
            className="signal-mark"
            data-signal={view.index}
            data-state={view.state}
            role="button"
            tabIndex={shown ? 0 : -1}
            aria-label={label}
            transform="translate(0 0)"
            visibility="hidden"
            onClick={toggle}
            onKeyDown={onKeyDown}
          >
            <title>{label}</title>
            <line className="switch-lever-stem" y2={-SIGNAL_RISE_PX} />
            <circle className="signal-mark-light" cy={-SIGNAL_RISE_PX} r={SIGNAL_RADIUS_PX} />
            <text className="station-mark-label" y={-SIGNAL_RISE_PX}>
              {order + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
