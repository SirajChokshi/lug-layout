import { MM_PER_STUD, PLATE_LDU, STUD_LDU, mmFromLdu } from "@brr/math";
import type { WorldBox } from "@brr/render";

export const MM_PER_CM = 10;
const TENTHS = 10;

export type LabelKind =
  | "ruler"
  | "draft"
  | "ghost"
  | "selection"
  | "table"
  | "height"
  | "note"
  | "unloaded";

export interface LabelView {
  readonly id: string;
  readonly kind: LabelKind;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function tenths(value: number): string {
  const rounded = Math.round(value * TENTHS) / TENTHS;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function studsText(ldu: number): string {
  return tenths(ldu / STUD_LDU);
}

export function cmText(ldu: number): string {
  return tenths(((ldu / STUD_LDU) * MM_PER_STUD) / MM_PER_CM);
}

export function heightText(ldu: number): string {
  const plates = tenths(ldu / PLATE_LDU);
  return `${plates} ${plates === "1" ? "plate" : "plates"} (${tenths(mmFromLdu(ldu))} mm)`;
}

export function lengthText(ldu: number): string {
  const studs = studsText(ldu);
  return `${studs} ${studs === "1" ? "stud" : "studs"} · ${cmText(ldu)} cm`;
}

export function areaText(widthLdu: number, depthLdu: number): string {
  return `${studsText(widthLdu)} × ${studsText(depthLdu)} studs · ${cmText(widthLdu)} × ${cmText(depthLdu)} cm`;
}

export type StudPair = readonly [number, number];

export type ItemSize =
  | { readonly kind: "field"; readonly studs: StudPair | null; readonly reachLdu: StudPair }
  | { readonly kind: "straight"; readonly lengthStuds: number }
  | { readonly kind: "curve"; readonly radiusStuds: number; readonly degrees: number }
  | {
      readonly kind: "switch";
      readonly lengthStuds: number | null;
      readonly radiusStuds: number | null;
    }
  | { readonly kind: "none" };

export type SizeStyle = "full" | "short" | "compact";

export const NO_SIZE: ItemSize = { kind: "none" };
const REACH_LEAD = " · ";

function pairText([width, depth]: StudPair, joiner: string): string {
  return `${width}${joiner}${depth}`;
}

function reachText([width, depth]: StudPair, joiner: string): string {
  return `${studsText(width)}${joiner}${studsText(depth)}`;
}

function reachesPast(studs: StudPair, reachLdu: StudPair): boolean {
  return studsText(reachLdu[0]) !== String(studs[0]) || studsText(reachLdu[1]) !== String(studs[1]);
}

function fieldText(
  { studs, reachLdu }: Extract<ItemSize, { kind: "field" }>,
  style: SizeStyle,
): string {
  if (studs === null) {
    return style === "compact" ? reachText(reachLdu, "×") : `${reachText(reachLdu, " × ")} studs`;
  }
  if (style === "compact") return pairText(studs, "×");
  const base = `${pairText(studs, " × ")} studs`;
  return style === "full" && reachesPast(studs, reachLdu)
    ? `${base}${REACH_LEAD}reaches ${reachText(reachLdu, " × ")}`
    : base;
}

export function latticeStudsText(studs: {
  readonly studsWide: number;
  readonly studsDeep: number;
}): string {
  return `${studs.studsWide} × ${studs.studsDeep} studs on the lattice`;
}

export function tableDepthText(size: ItemSize): string {
  if (size.kind !== "field") return "";
  const depth = studsText(size.reachLdu[1]);
  return `needs ${depth}-deep table`;
}

function switchText(
  { lengthStuds, radiusStuds }: Extract<ItemSize, { kind: "switch" }>,
  style: SizeStyle,
): string {
  const branch = radiusStuds === null ? "" : `R${radiusStuds}`;
  if (style === "compact") return branch === "" ? "switch" : `${branch} switch`;
  const length = lengthStuds === null ? "switch" : `${lengthStuds} studs long`;
  return branch === "" ? length : `${length}, ${branch} branch`;
}

export function sizeText(size: ItemSize, style: SizeStyle = "full"): string {
  switch (size.kind) {
    case "field":
      return fieldText(size, style);
    case "straight":
      return style === "compact"
        ? `${size.lengthStuds} long`
        : `${size.lengthStuds} ${size.lengthStuds === 1 ? "stud" : "studs"} long`;
    case "curve":
      return style === "compact"
        ? `R${size.radiusStuds} ${tenths(size.degrees)}°`
        : `R${size.radiusStuds} curve, ${tenths(size.degrees)}°`;
    case "switch":
      return switchText(size, style);
    case "none":
      return "";
    default: {
      const unhandled: never = size;
      throw new Error(`unhandled size ${JSON.stringify(unhandled)}`);
    }
  }
}

const MEASURED_TEXT = new WeakMap<ItemSize, string>();
const TURNED_SIZE = new WeakMap<ItemSize, ItemSize>();

function measured(size: ItemSize): string {
  if (size.kind !== "field") return sizeText(size);
  const [wide, deep] = size.studs?.map((studs) => studs * STUD_LDU) ?? size.reachLdu;
  const cm = `${cmText(wide)} × ${cmText(deep)} cm`;
  const text = sizeText(size);
  const [base, ...rest] = text.split(REACH_LEAD);
  return [`${base} (${cm})`, ...rest].join(REACH_LEAD);
}

function measuredText(size: ItemSize): string {
  const known = MEASURED_TEXT.get(size);
  if (known !== undefined) return known;
  const text = measured(size);
  MEASURED_TEXT.set(size, text);
  return text;
}

export function sizedBoxLabel(
  id: string,
  kind: LabelKind,
  box: WorldBox,
  size: ItemSize,
): LabelView {
  return {
    id,
    kind,
    text: measuredText(size),
    x: (box.minX + box.maxX) / 2,
    y: box.maxY,
    z: (box.minZ + box.maxZ) / 2,
  };
}

export function turnedSize(size: ItemSize, rot: number): ItemSize {
  if (size.kind !== "field" || rot % 2 === 0) return size;
  const known = TURNED_SIZE.get(size);
  if (known !== undefined) return known;
  const [reachWide, reachDeep] = size.reachLdu;
  const turned: ItemSize = {
    kind: "field",
    studs: size.studs && [size.studs[1], size.studs[0]],
    reachLdu: [reachDeep, reachWide],
  };
  TURNED_SIZE.set(size, turned);
  return turned;
}
