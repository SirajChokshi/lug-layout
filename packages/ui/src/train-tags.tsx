import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  STUD_LDU,
  type ITrainPlay,
  type PlayTrainView,
} from "@brr/client";
import { useEffect, useRef } from "react";
import { placedLabel, type PlacedLabel } from "./scene-labels.tsx";
import { usePlaySnapshot } from "./use-play.ts";

const TAG_RISE_PX = 34;
const TAG_LABEL_CHARACTERS = 26;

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
  const nodes = layer.children;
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
  return `${train.index + 1} · ${train.label}`;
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
      <text className="train-tag-text" textAnchor="middle">
        {driven ? "▸ " : ""}
        {shortName(train)} · {speedText(train)}
      </text>
    </g>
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
    return () => cancelAnimationFrame(frame);
  }, [play, count]);
  if (count === 0) return null;
  return (
    <svg className="train-tags" ref={layerRef} role="group" aria-label="Trains on the table">
      {trains.map((train) => (
        <Tag key={train.index} play={play} train={train} driven={train.index === driven} />
      ))}
    </svg>
  );
}
