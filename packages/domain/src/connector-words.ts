import { AXIS_FREE, VECTOR_FLOATS } from "./connect/connector-table.ts";
import type { SnapShapes } from "./connect/snap-shapes.ts";

export const CONNECTOR_WORDS_FORMAT = 1;
const HEADER_WORDS = 4;
const FACE_WORDS = 11;
const SECTION_WORDS = 5;
const NO_GROUP = 0;
const BYTES_PER_WORD = 4;
const FLOAT_BYTES = 8;
const BITS_PER_BYTE = 8;
const floatBits = new DataView(new ArrayBuffer(FLOAT_BYTES));
const ONE_BYTE = 0x80;
const TWO_BYTES = 0x800;
const SURROGATE_FIRST = 0xd800;
const SURROGATE_LAST = 0xdfff;
const CONTINUATION = 0x80;
const CONTINUATION_BITS = 6;
const CONTINUATION_MASK = 0x3f;
const LEAD_TWO = 0xc0;
const LEAD_THREE = 0xe0;
const LEAD_FOUR = 0xf0;

export interface FaceColumns {
  readonly count: number;
  readonly shape: ArrayLike<number>;
  readonly gender: ArrayLike<number>;
  readonly origin: ArrayLike<number>;
  readonly axis: ArrayLike<number>;
}

function utf8(text: string): number[] {
  const bytes: number[] = [];
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    if (point >= SURROGATE_FIRST && point <= SURROGATE_LAST) {
      throw new RangeError(`snap group "${text}" holds a lone surrogate`);
    }
    if (point < ONE_BYTE) {
      bytes.push(point);
    } else if (point < TWO_BYTES) {
      bytes.push(LEAD_TWO | (point >> CONTINUATION_BITS), continuation(point, 0));
    } else if (point < 0x10000) {
      bytes.push(
        LEAD_THREE | (point >> (2 * CONTINUATION_BITS)),
        continuation(point, 1),
        continuation(point, 0),
      );
    } else {
      bytes.push(
        LEAD_FOUR | (point >> (3 * CONTINUATION_BITS)),
        continuation(point, 2),
        continuation(point, 1),
        continuation(point, 0),
      );
    }
  }
  return bytes;
}

function writeFloat(words: Uint32Array, at: number, value: number): void {
  floatBits.setFloat64(0, value, true);
  words[at] = floatBits.getUint32(0, true);
  words[at + 1] = floatBits.getUint32(BYTES_PER_WORD, true);
}

function continuation(point: number, shift: number): number {
  return CONTINUATION | ((point >> (shift * CONTINUATION_BITS)) & CONTINUATION_MASK);
}

export function connectorWords(faces: FaceColumns, shapes: SnapShapes): Uint32Array<ArrayBuffer> {
  const kept: number[] = [];
  let sections = 0;
  const groups: string[] = [];
  const groupOf = new Map<string, number>();
  for (let i = 0; i < faces.count; i++) {
    if ((faces.axis[i] ?? AXIS_FREE) === AXIS_FREE) continue;
    kept.push(i);
    sections += shapes.sectionCount(faces.shape[i] ?? 0);
    const group = shapes.groupName(faces.shape[i] ?? 0);
    if (group !== "" && !groupOf.has(group)) {
      groups.push(group);
      groupOf.set(group, groups.length);
    }
  }
  const groupBytes = groups.map(utf8);
  const groupWords = groupBytes.reduce(
    (total, bytes) => total + 1 + Math.ceil(bytes.length / BYTES_PER_WORD),
    0,
  );
  const words = new Uint32Array(
    HEADER_WORDS + kept.length * FACE_WORDS + sections * SECTION_WORDS + groupWords,
  );
  words[0] = CONNECTOR_WORDS_FORMAT;
  words[1] = kept.length;
  words[2] = sections;
  words[3] = groups.length;
  let at = HEADER_WORDS;
  let section = 0;
  let sectionAt = HEADER_WORDS + kept.length * FACE_WORDS;
  for (const i of kept) {
    const shape = faces.shape[i] ?? 0;
    const group = shapes.groupName(shape);
    const count = shapes.sectionCount(shape);
    const o = i * VECTOR_FLOATS;
    words.set(
      [
        i,
        faces.gender[i] ?? 0,
        faces.axis[i] ?? 0,
        faces.origin[o] ?? 0,
        faces.origin[o + 1] ?? 0,
        faces.origin[o + 2] ?? 0,
        shapes.caps(shape),
        shapes.slides(shape) ? 1 : 0,
        group === "" ? NO_GROUP : (groupOf.get(group) ?? NO_GROUP),
        section,
        count,
      ],
      at,
    );
    at += FACE_WORDS;
    const first = shapes.firstSection(shape);
    for (let s = first; s < first + count; s++) {
      words[sectionAt] = shapes.internedCode(s);
      writeFloat(words, sectionAt + 1, shapes.internedSize(s));
      writeFloat(words, sectionAt + 3, shapes.span(s));
      sectionAt += SECTION_WORDS;
      section++;
    }
  }
  at = sectionAt;
  for (const bytes of groupBytes) {
    words[at++] = bytes.length;
    for (let b = 0; b < bytes.length; b++) {
      const word = at + Math.floor(b / BYTES_PER_WORD);
      words[word] =
        ((words[word] ?? 0) | ((bytes[b] ?? 0) << ((b % BYTES_PER_WORD) * BITS_PER_BYTE))) >>> 0;
    }
    at += Math.ceil(bytes.length / BYTES_PER_WORD);
  }
  return words;
}
