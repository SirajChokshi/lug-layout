import { readFileSync } from "node:fs";
import {
  STUD_LDU,
  ZETA16_STEP_RADIANS,
  attachPose16,
  composePose16,
  pose16,
  zeta16,
  zeta16Direction,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";

interface CatalogPiece {
  readonly id: string;
  readonly connectors: ReadonlyArray<{
    readonly coefficients: ReadonlyArray<string>;
    readonly heading: number;
  }>;
  readonly partFrame: {
    readonly xLdu: number;
    readonly zLdu: number;
    readonly headingHalfSteps: number;
  };
}

export type TrackStep = readonly [piece: string, entry: number, exit: number];

export interface LaidStep {
  readonly piece: string;
  readonly file: string;
  readonly placement: Pose16;
}

const CATALOG = new URL("../../../docs/verified-facts/track-catalog.json", import.meta.url);
const LDRAW_DECIMALS = 6;
const LDRAW_NAMESPACE = "ldraw:";

const pieces = (
  JSON.parse(readFileSync(CATALOG, "utf8")) as { readonly pieces: ReadonlyArray<CatalogPiece> }
).pieces;

function catalogPiece(id: string): CatalogPiece {
  const found = pieces.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`${id} isn't in the verified track catalog`);
  return found;
}

export function connector(id: string, index: number): Pose16 {
  const end = catalogPiece(id).connectors[index];
  if (!end) throw new Error(`${id} has no connector ${index}`);
  return pose16(zeta16(end.coefficients.map((value) => BigInt(value))), end.heading);
}

function decimal(value: number): string {
  const text = value.toFixed(LDRAW_DECIMALS).replace(/\.?0+$/u, "");
  return text === "-0" ? "0" : text;
}

export function repeated(step: TrackStep, count: number): ReadonlyArray<TrackStep> {
  return Array.from({ length: count }, () => step);
}

export function laidFrom(
  from: Pose16,
  steps: ReadonlyArray<TrackStep>,
  file: (piece: string) => string = (piece) => `${piece.replace(LDRAW_NAMESPACE, "")}.dat`,
): ReadonlyArray<LaidStep> {
  let end = from;
  return steps.map(([piece, entry, exit]) => {
    const placement = attachPose16(connector(piece, entry), end);
    end = composePose16(placement, connector(piece, exit));
    return { piece, file: file(piece), placement };
  });
}

export function ldrawLine({ piece, file, placement }: LaidStep): string {
  const { partFrame } = catalogPiece(piece);
  const at = zeta16ToStuds(placement.position);
  const facing = zeta16Direction(placement.heading);
  const x = at.x * STUD_LDU + facing.x * partFrame.xLdu - facing.z * partFrame.zLdu;
  const z = at.z * STUD_LDU + facing.z * partFrame.xLdu + facing.x * partFrame.zLdu;
  const turn = (placement.heading + partFrame.headingHalfSteps / 2) * ZETA16_STEP_RADIANS;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const matrix = [cos, 0, sin, 0, 1, 0, -sin, 0, cos];
  return ["1 16", ...[x, 0, -z, ...matrix].map(decimal), file].join(" ");
}

export function userFileHeader(name: string): ReadonlyArray<string> {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  ];
}

export function userFile(name: string, lines: ReadonlyArray<string>): string {
  return [...userFileHeader(name), ...lines, ""].join("\n");
}
