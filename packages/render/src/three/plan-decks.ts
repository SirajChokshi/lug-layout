import { Color, DoubleSide, MeshBasicNodeMaterial, type Node } from "three/webgpu";
import { attribute, float, mix, normalize, positionGeometry, varying, vec2, vec3 } from "three/tsl";
import { trackLevelTone, trackRampFootTone, type TrackLevelTone } from "../plan-track-levels.ts";

const RGB = 3;
export const DECK_EDGE_OUTWARD = 1;
export const DECK_STROKE_CENTRED = 0;

function sameHeights(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class TrackLevelScale {
  private heights = new Float64Array(1);
  private fills = new Float32Array(RGB);
  private inks = new Float32Array(RGB);
  private widths = new Float32Array(1);
  private readonly color = new Color();

  constructor() {
    this.tone(new Float64Array(0));
  }

  set(heightsLdu: Float64Array): boolean {
    if (sameHeights(heightsLdu, this.heights.subarray(1))) return false;
    this.tone(heightsLdu);
    return true;
  }

  fillAt(heightLdu: number, out: Float32Array, at: number): void {
    this.mixed(this.fills, heightLdu, out, at);
  }

  inkAt(heightLdu: number, out: Float32Array, at: number): void {
    this.mixed(this.inks, heightLdu, out, at);
  }

  inkWidthAt(heightLdu: number): number {
    const low = this.lowStop(heightLdu);
    const along = this.alongFrom(low, heightLdu);
    const a = this.widths[low] ?? 0;
    const b = this.widths[Math.min(low + 1, this.widths.length - 1)] ?? a;
    return a + (b - a) * along;
  }

  private tone(heightsLdu: Float64Array): void {
    const levels = heightsLdu.length;
    const stops = levels + 1;
    this.heights = new Float64Array(stops);
    this.heights.set(heightsLdu, 1);
    this.fills = new Float32Array(stops * RGB);
    this.inks = new Float32Array(stops * RGB);
    this.widths = new Float32Array(stops);
    this.stop(0, trackRampFootTone());
    for (let rank = 0; rank < levels; rank++) this.stop(rank + 1, trackLevelTone(rank, levels));
  }

  private stop(at: number, tone: TrackLevelTone): void {
    this.color.setHex(tone.fillSrgb).toArray(this.fills, at * RGB);
    this.color.setHex(tone.inkSrgb).toArray(this.inks, at * RGB);
    this.widths[at] = tone.inkWidthPx;
  }

  private lowStop(heightLdu: number): number {
    const heights = this.heights;
    let low = 0;
    for (let i = 1; i < heights.length - 1; i++) if ((heights[i] ?? 0) <= heightLdu) low = i;
    return low;
  }

  private alongFrom(low: number, heightLdu: number): number {
    const from = this.heights[low];
    const to = this.heights[low + 1];
    if (from === undefined || to === undefined || to <= from)
      return heightLdu > (from ?? 0) ? 1 : 0;
    return Math.min(Math.max((heightLdu - from) / (to - from), 0), 1);
  }

  private mixed(stops: Float32Array, heightLdu: number, out: Float32Array, at: number): void {
    const low = this.lowStop(heightLdu);
    const along = this.alongFrom(low, heightLdu);
    const high = Math.min(low + 1, stops.length / RGB - 1);
    for (let k = 0; k < RGB; k++) {
      const a = stops[low * RGB + k] ?? 0;
      const b = stops[high * RGB + k] ?? a;
      out[at + k] = a + (b - a) * along;
    }
  }
}

export function linearColor(srgb: number): Node<"vec3"> {
  const color = new Color(srgb);
  return vec3(color.r, color.g, color.b);
}

export function deckFillMaterial(): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({ vertexColors: true, side: DoubleSide });
}

export function deckStrokeMaterial(
  extraHalfWidthPx: number,
  color: Node<"vec3"> | null,
  lduPerPx: Node<"float">,
  transparent: boolean,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide, transparent, depthWrite: true });
  const corner = positionGeometry.xz;
  const from = attribute("deckFrom", "vec4");
  const to = attribute("deckTo", "vec4");
  const along = normalize(to.xz.sub(from.xz));
  const across = vec2(along.y.negate(), along.x);
  const half = from.w.add(extraHalfWidthPx).mul(lduPerPx);
  const outerEdge = from.w.mul(2).add(extraHalfWidthPx).mul(lduPerPx);
  const cap = half.mul(to.w.oneMinus());
  const inner = mix(half.negate(), float(0), to.w);
  const outer = mix(half, outerEdge, to.w);
  const point = mix(from.xz.sub(along.mul(cap)), to.xz.add(along.mul(cap)), corner.x).add(
    across.mul(mix(inner, outer, corner.y)),
  );
  material.positionNode = vec3(point.x, mix(from.y, to.y, corner.x), point.y);
  material.colorNode = color ?? varying(attribute("deckInk", "vec4").xyz);
  return material;
}
