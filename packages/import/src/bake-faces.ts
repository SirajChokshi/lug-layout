import type { PartConnectors } from "@brr/catalog";
import { AXIS_FREE } from "@brr/domain";

export interface BakeFaces {
  readonly instanceParts: Uint32Array;
  readonly partStarts: Uint32Array;
  readonly sixteenths: Int32Array;
  readonly directions: Uint8Array;
  readonly genders: Uint8Array;
  readonly caps: Uint8Array;
  readonly slides: Uint8Array;
  readonly groups: ReadonlyArray<string>;
  readonly sectionStarts: Uint32Array;
  readonly sectionCodes: Uint8Array;
  readonly sectionSizes: Float64Array;
  readonly sectionLengths: Float64Array;
  readonly pieces: Uint16Array;
  readonly freeConnectors: ReadonlyArray<FreeConnector>;
}

export interface FreeConnector {
  readonly part: number;
  readonly male: boolean;
  readonly origin: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly caps: number;
  readonly slide: boolean;
  readonly group: string;
  readonly sections: ReadonlyArray<{
    readonly code: number;
    readonly size: number;
    readonly length: number;
  }>;
}

const COORDINATES = 3;
const GENDER_MALE = 0;

function freeConnectors(parts: ReadonlyArray<PartConnectors | null>): FreeConnector[] {
  const out: FreeConnector[] = [];
  parts.forEach((part, index) => {
    if (part === null) return;
    for (let f = 0; f < part.freeFace.length; f++) {
      const k = part.freeFace[f] ?? 0;
      const from = part.sectionStart[k] ?? 0;
      const to = from + (part.sectionCount[k] ?? 0);
      const sections = [];
      for (let s = from; s < to; s++) {
        sections.push({
          code: part.sectionCode[s] ?? 0,
          size: part.sectionSize[s] ?? 0,
          length: part.sectionLength[s] ?? 0,
        });
      }
      out.push({
        part: index,
        male: (part.gender[k] ?? GENDER_MALE) === GENDER_MALE,
        origin: [
          part.freeOrigin[f * COORDINATES] ?? 0,
          part.freeOrigin[f * COORDINATES + 1] ?? 0,
          part.freeOrigin[f * COORDINATES + 2] ?? 0,
        ],
        axis: [
          part.freeAxis[f * COORDINATES] ?? 0,
          part.freeAxis[f * COORDINATES + 1] ?? 0,
          part.freeAxis[f * COORDINATES + 2] ?? 0,
        ],
        caps: part.caps[k] ?? 0,
        slide: (part.slide[k] ?? 0) !== 0,
        group: part.group[k] ?? "",
        sections,
      });
    }
  });
  return out;
}

function isAxial(part: PartConnectors, connector: number): boolean {
  return (part.axis[connector] ?? AXIS_FREE) !== AXIS_FREE;
}

interface FaceCounts {
  readonly faces: number;
  readonly sections: number;
}

function faceCounts(part: PartConnectors | null): FaceCounts {
  let faces = 0;
  let sections = 0;
  if (part === null) return { faces, sections };
  for (let k = 0; k < part.count; k++) {
    if (!isAxial(part, k)) continue;
    faces++;
    sections += part.sectionCount[k] ?? 0;
  }
  return { faces, sections };
}

export function bakeFaces(
  instanceParts: Uint32Array,
  parts: ReadonlyArray<PartConnectors | null>,
): BakeFaces {
  const partStarts = new Uint32Array(parts.length + 1);
  let sectionTotal = 0;
  for (let p = 0; p < parts.length; p++) {
    const counts = faceCounts(parts[p] ?? null);
    partStarts[p + 1] = (partStarts[p] ?? 0) + counts.faces;
    sectionTotal += counts.sections;
  }
  const faces = partStarts[parts.length] ?? 0;
  const sixteenths = new Int32Array(faces * COORDINATES);
  const directions = new Uint8Array(faces);
  const genders = new Uint8Array(faces);
  const caps = new Uint8Array(faces);
  const slides = new Uint8Array(faces);
  const groups: string[] = [];
  const sectionStarts = new Uint32Array(faces + 1);
  const sectionCodes = new Uint8Array(sectionTotal);
  const sectionSizes = new Float64Array(sectionTotal);
  const sectionLengths = new Float64Array(sectionTotal);
  const pieces = new Uint16Array(faces);
  let face = 0;
  let section = 0;
  for (const part of parts) {
    if (part === null) continue;
    for (let k = 0; k < part.count; k++) {
      if (!isAxial(part, k)) continue;
      sixteenths.set(
        part.origin.subarray(k * COORDINATES, (k + 1) * COORDINATES),
        face * COORDINATES,
      );
      directions[face] = part.axis[k] ?? AXIS_FREE;
      genders[face] = part.gender[k] ?? 0;
      caps[face] = part.caps[k] ?? 0;
      slides[face] = part.slide[k] ?? 0;
      pieces[face] = part.piece[k] ?? 0;
      groups.push(part.group[k] ?? "");
      const from = part.sectionStart[k] ?? 0;
      const to = from + (part.sectionCount[k] ?? 0);
      sectionCodes.set(part.sectionCode.subarray(from, to), section);
      sectionSizes.set(part.sectionSize.subarray(from, to), section);
      sectionLengths.set(part.sectionLength.subarray(from, to), section);
      section += to - from;
      face++;
      sectionStarts[face] = section;
    }
  }
  return {
    instanceParts,
    partStarts,
    sixteenths,
    directions,
    genders,
    caps,
    slides,
    groups,
    sectionStarts,
    sectionCodes,
    sectionSizes,
    sectionLengths,
    pieces,
    freeConnectors: freeConnectors(parts),
  };
}
