import { encodeCatalogPack } from "@brr/schema/bundle";
import { constants as zlib, gzipSync } from "node:zlib";

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const CHUNK_ALIGNMENT = 4;
const START_PACK_BUDGET_BYTES = 128 * 1024;
const START_PACK_NAME = "mesh-pack-start.bin";

export interface PackedMesh {
  readonly file: string;
  readonly glb: Uint8Array;
}

export interface MeshPack {
  readonly name: string;
  readonly meshes: ReadonlyArray<string>;
  readonly bytes: Uint8Array;
  readonly atStart: boolean;
}

export interface MeshPackGroup {
  readonly name: string;
  readonly files: ReadonlyArray<string>;
}

export interface MeshPackInputs {
  readonly catalog: ReadonlyArray<MeshPackGroup>;
  readonly models: ReadonlyArray<MeshPackGroup>;
  readonly read: (file: string) => Promise<Uint8Array>;
}

export function meshOnlyGlb(glb: Uint8Array): Uint8Array {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonStart = HEADER_BYTES + CHUNK_HEADER_BYTES;
  const jsonEnd = jsonStart + view.getUint32(HEADER_BYTES, true);
  const { extras: _extras, ...mesh } = JSON.parse(
    new TextDecoder().decode(glb.subarray(jsonStart, jsonEnd)),
  );
  const text = JSON.stringify(mesh);
  const padded = text.padEnd(Math.ceil(text.length / CHUNK_ALIGNMENT) * CHUNK_ALIGNMENT, " ");
  const json = new TextEncoder().encode(padded);
  if (json.length !== padded.length) throw new Error("a part mesh's glTF names must be ASCII");
  const binary = glb.subarray(jsonEnd);
  const out = new Uint8Array(jsonStart + json.length + binary.length);
  const header = new DataView(out.buffer);
  header.setUint32(0, GLB_MAGIC, true);
  header.setUint32(4, GLB_VERSION, true);
  header.setUint32(8, out.length, true);
  header.setUint32(HEADER_BYTES, json.length, true);
  header.setUint32(HEADER_BYTES + 4, CHUNK_JSON, true);
  out.set(json, jsonStart);
  out.set(binary, jsonStart + json.length);
  return out;
}

function packed(name: string, meshes: ReadonlyArray<PackedMesh>, atStart: boolean): MeshPack {
  const files = meshes.map(({ file, glb }) => [file, glb] as const);
  return {
    name,
    meshes: meshes.map(({ file }) => file),
    bytes: gzipSync(encodeCatalogPack(files), { level: zlib.Z_BEST_COMPRESSION }),
    atStart,
  };
}

export async function meshPacks({
  catalog,
  models,
  read,
}: MeshPackInputs): Promise<ReadonlyArray<MeshPack>> {
  const meshes = new Map<string, Promise<PackedMesh>>();
  const mesh = (file: string): Promise<PackedMesh> => {
    const known = meshes.get(file);
    if (known) return known;
    const stripped = read(file).then((glb) => ({ file, glb: meshOnlyGlb(glb) }));
    meshes.set(file, stripped);
    return stripped;
  };
  const groupPack = async ({ name, files }: MeshPackGroup): Promise<MeshPack> =>
    packed(`mesh-pack-${name}.bin`, await Promise.all(files.map(mesh)), false);

  const alone = await Promise.all(catalog.map(groupPack));
  const smallestFirst = alone.toSorted((a, b) => a.bytes.length - b.bytes.length);
  const started: string[] = [];
  let startBytes = 0;
  for (const { bytes, meshes: files } of smallestFirst) {
    startBytes += bytes.length;
    if (startBytes > START_PACK_BUDGET_BYTES) break;
    started.push(...files);
  }
  const start = new Set(started);
  const startPack = packed(START_PACK_NAME, await Promise.all(started.map(mesh)), true);
  return [
    ...(started.length > 0 ? [startPack] : []),
    ...alone.filter(({ meshes: files }) => !files.every((file) => start.has(file))),
    ...(await Promise.all(models.filter(({ files }) => files.length > 0).map(groupPack))),
  ];
}
