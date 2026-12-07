import { parseGlb, readPartMesh } from "@brr/catalog/glb";
import { headingFootprints, planHull, verticalRange } from "@brr/domain/heading-footprints";
import { withoutDegeneratePieces } from "@brr/domain/degenerate-outline";
import { pieceFrameOutline } from "@brr/domain/piece-outline";
import {
  BundleCredit,
  BundleModelEntry,
  LevelCrossingFacts,
  ManifestPart,
  ModelFileCells,
  TrackCatalog,
  type CatalogPart,
  type PartExtras,
  type PartRole,
  type PartShape,
  type PlanOutline,
  type TrackPartFrame,
  type TrackShape,
  type TrackStudSurface,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { MANIFEST_FILE } from "./publish.ts";

export const PART_TABLE_FILE = "parts.json";
export const CREDIT_TABLE_FILE = "credits.json";

const CATALOG_PART_ROLES: ReadonlySet<PartRole> = new Set(["ground", "road", "track"]);
const TABLE_KEYS: ReadonlySet<string> = new Set(["parts", "credits"]);
const UNSAFE_FILE_CHARACTERS = /[^A-Za-z0-9_-]/gu;

const CompiledPart = v.object({ ...ManifestPart.entries, cells: v.optional(ModelFileCells) });
type CompiledPart = v.InferOutput<typeof CompiledPart>;

const CompiledTables = v.object({
  parts: v.array(CompiledPart),
  credits: v.array(BundleCredit),
  models: v.array(BundleModelEntry),
  trackCatalog: TrackCatalog,
  levelCrossing: LevelCrossingFacts,
});

const RawModelFile = v.object({ parts: v.array(v.string()) });

export function shapeFileName(partId: string): string {
  return `shape-${partId.replace(UNSAFE_FILE_CHARACTERS, "_")}.json`;
}

function arrayBuffer(bytes: Buffer): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function partShape(
  part: ManifestPart,
  {
    studs,
    technic,
    rolling,
    topSurface,
  }: Pick<PartExtras, "studs" | "technic" | "rolling" | "topSurface">,
  outline: PlanOutline | undefined,
): PartShape {
  return {
    id: part.id,
    title: part.title,
    role: part.role,
    file: part.file,
    bounds: part.bounds,
    studs,
    ...(part.displayColor ? { displayColor: part.displayColor } : {}),
    ...(part.producedColors ? { producedColors: part.producedColors } : {}),
    ...(technic ? { technic } : {}),
    ...(rolling ? { rolling } : {}),
    ...(topSurface ? { topSurface } : {}),
    ...(outline ? { outline } : {}),
  };
}

export interface CatalogOutlines {
  readonly plan: ReadonlyMap<string, PlanOutline>;
  readonly studSurfaces: ReadonlyMap<string, TrackStudSurface>;
}

function trackShape(
  piece: string,
  positions: Float32Array,
  frame: TrackPartFrame,
  outline: PlanOutline,
  studSurface: TrackStudSurface | undefined,
): TrackShape {
  const [minY, maxY] = verticalRange(positions);
  return {
    piece,
    footprints: Array.from(headingFootprints(positions, frame.headingHalfSteps)),
    hull: Array.from(planHull(positions, frame.headingHalfSteps)),
    minY,
    maxY,
    outline: withoutDegeneratePieces(pieceFrameOutline(outline, frame)),
    ...(studSurface
      ? {
          studSurface: {
            y: studSurface.y,
            above: withoutDegeneratePieces(pieceFrameOutline(studSurface.above, frame)),
          },
        }
      : {}),
  };
}

function withoutCells({ cells: _cells, ...part }: CompiledPart): ManifestPart {
  return part;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value));
}

export async function attachRecords(directory: string, outlines: CatalogOutlines): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const compiled: Record<string, unknown> = JSON.parse(await readFile(manifestPath, "utf8"));
  const { parts, credits, models, trackCatalog, levelCrossing } = decodedOrThrow(
    decode(CompiledTables, compiled),
    manifestPath,
  );
  const shapes = new Map<string, PartShape>();
  const positions = new Map<string, Float32Array>();
  for (const part of parts) {
    const glb = parseGlb(arrayBuffer(await readFile(join(directory, part.file))), part.file);
    shapes.set(part.id, partShape(part, glb.document.extras, outlines.plan.get(part.id)));
    if (part.role === "track") positions.set(part.id, readPartMesh(glb, part.file).positions);
  }
  const shapeOf = (id: string, where: string): PartShape => {
    const shape = shapes.get(id);
    if (!shape) throw new Error(`${where}: part ${id} is not in the bundle`);
    return shape;
  };
  for (const model of models) {
    const path = join(directory, model.file);
    const raw: Record<string, unknown> = JSON.parse(await readFile(path, "utf8"));
    const { parts: ids } = decodedOrThrow(decode(RawModelFile, raw), model.file);
    await writeJson(path, { ...raw, shapes: ids.map((id) => shapeOf(id, model.file)) });
  }
  const tableParts = parts.map(withoutCells);
  const catalogParts: CatalogPart[] = [];
  const shapeFiles = new Set<string>();
  const ramps = new Set(levelCrossing.ramps.map((ramp) => ramp.part));
  for (const part of parts) {
    if (!CATALOG_PART_ROLES.has(part.role) && !ramps.has(part.id)) continue;
    const file = shapeFileName(part.id);
    if (shapeFiles.has(file)) throw new Error(`two catalog parts share the shape file ${file}`);
    shapeFiles.add(file);
    const shape = shapeOf(part.id, file);
    await writeJson(join(directory, file), part.cells ? { ...shape, cells: part.cells } : shape);
    catalogParts.push({ ...withoutCells(part), shape: { file } });
  }
  const trackShapes = trackCatalog.pieces.map((piece) => {
    const mesh = positions.get(piece.part);
    if (!mesh)
      throw new Error(`track piece ${piece.id} names ${piece.part}, not a bundled track part`);
    const outline = outlines.plan.get(piece.part);
    if (!outline) throw new Error(`track piece ${piece.id} has no plan outline for ${piece.part}`);
    return trackShape(
      piece.id,
      mesh,
      piece.partFrame,
      outline,
      outlines.studSurfaces.get(piece.part),
    );
  });
  await writeJson(join(directory, PART_TABLE_FILE), { parts: tableParts });
  await writeJson(join(directory, CREDIT_TABLE_FILE), { credits });
  const rest = Object.fromEntries(Object.entries(compiled).filter(([key]) => !TABLE_KEYS.has(key)));
  await writeFile(
    manifestPath,
    `${JSON.stringify(
      {
        ...rest,
        catalogParts,
        trackShapes,
        partTable: { file: PART_TABLE_FILE },
        creditTable: { file: CREDIT_TABLE_FILE },
      },
      null,
      2,
    )}\n`,
  );
}
