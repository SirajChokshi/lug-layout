import type { PartConnectors } from "@brr/catalog/connector-records";
import { CONNECTOR_SOURCE, PartExtras } from "@brr/schema/bundle";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import { decode, decodedOrThrow } from "@brr/schema/decode";

const GLB_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;

const { section: SECTION, gender: GENDER } = COMPILER_WIRE;
const SECTION_NAMES: ReadonlyMap<number, string> = new Map([
  [SECTION.round, "round"],
  [SECTION.axle, "axle"],
  [SECTION.square, "square"],
  [SECTION.flareJoinsPrevious, "flared"],
  [SECTION.flareJoinsNext, "flared"],
  [SECTION.maleFinger, "finger"],
  [SECTION.femaleFinger, "finger"],
]);

export type RecordState =
  | "connector records"
  | "no connector records"
  | "refused connector records";

export interface DrawnPartConnectors {
  readonly title: string;
  readonly state: RecordState;
  readonly kinds: ReadonlySet<string>;
  readonly tiers: ReadonlySet<string>;
  readonly total: number;
  readonly refusal: string | null;
}

export function partExtras(glb: Uint8Array, label: string): PartExtras {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.byteLength < GLB_HEADER_BYTES + CHUNK_HEADER_BYTES)
    throw new Error(`${label}: not a GLB`);
  const length = view.getUint32(GLB_HEADER_BYTES, true);
  const start = GLB_HEADER_BYTES + CHUNK_HEADER_BYTES;
  const document: unknown = JSON.parse(
    new TextDecoder().decode(glb.subarray(start, start + length)),
  );
  const extras: unknown =
    typeof document === "object" && document !== null ? Reflect.get(document, "extras") : null;
  return decodedOrThrow(decode(PartExtras, extras), `${label} extras`);
}

function kindsOf(connectors: PartConnectors): ReadonlySet<string> {
  const kinds = new Set<string>();
  for (let face = 0; face < connectors.count; face++) {
    const gender = connectors.gender[face] === GENDER.male ? "male" : "female";
    const start = connectors.sectionStart[face] ?? 0;
    const end = start + (connectors.sectionCount[face] ?? 0);
    for (let section = start; section < end; section++) {
      const code = connectors.sectionCode[section] ?? 0;
      kinds.add(`${gender} ${SECTION_NAMES.get(code) ?? `section ${code}`}`);
    }
  }
  return kinds;
}

function tiersOf(connectors: PartConnectors): ReadonlySet<string> {
  return new Set(
    Object.entries(CONNECTOR_SOURCE).flatMap(([tier, code]) =>
      connectors.source.includes(code) ? [tier] : [],
    ),
  );
}

export function drawnPartConnectors(
  title: string,
  connectors: PartConnectors | null,
  refusal: string | null,
): DrawnPartConnectors {
  if (connectors === null) {
    return {
      title,
      state: refusal === null ? "no connector records" : "refused connector records",
      kinds: new Set(),
      tiers: new Set(),
      total: 0,
      refusal,
    };
  }
  return {
    title,
    state: "connector records",
    kinds: kindsOf(connectors),
    tiers: tiersOf(connectors),
    total: connectors.count,
    refusal: null,
  };
}
