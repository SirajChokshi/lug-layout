import { PartExtras } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";

const GLB_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;

export type ConnectorFamily = "stud record" | "technic hole record" | "technic shaft record";

export interface PartConnectors {
  readonly title: string;
  readonly source: "pre-engine records";
  readonly counts: ReadonlyMap<ConnectorFamily, number>;
  readonly total: number;
}

function glbJson(glb: Uint8Array, label: string): unknown {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.byteLength < GLB_HEADER_BYTES + CHUNK_HEADER_BYTES)
    throw new Error(`${label}: not a GLB`);
  const length = view.getUint32(GLB_HEADER_BYTES, true);
  const start = GLB_HEADER_BYTES + CHUNK_HEADER_BYTES;
  return JSON.parse(new TextDecoder().decode(glb.subarray(start, start + length)));
}

export function partExtras(glb: Uint8Array, label: string): PartExtras {
  const document = glbJson(glb, label);
  const extras: unknown =
    typeof document === "object" && document !== null ? Reflect.get(document, "extras") : null;
  return decodedOrThrow(decode(PartExtras, extras), `${label} extras`);
}

export function partConnectors(glb: Uint8Array, label: string): PartConnectors {
  const extras = partExtras(glb, label);
  const families: ReadonlyArray<readonly [ConnectorFamily, number]> = [
    ["stud record", extras.studs.length],
    ["technic hole record", extras.technic?.holes.length ?? 0],
    ["technic shaft record", extras.technic?.shaft ? 1 : 0],
  ];
  return {
    title: extras.ldraw.title,
    source: "pre-engine records",
    counts: new Map(families.filter(([, count]) => count > 0)),
    total: families.reduce((sum, [, count]) => sum + count, 0),
  };
}
