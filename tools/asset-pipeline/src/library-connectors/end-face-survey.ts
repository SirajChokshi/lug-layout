import type { BundleSource, LibraryEndFaces, PlacedCatalogTrack } from "@brr/schema/bundle";
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withMeasuredRails } from "../track/native-track.ts";

export const LIBRARY_END_FACES = "tools/asset-pipeline/library-end-faces.json";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TRACK_GEOMETRY = join(REPO_ROOT, "target", "release", "track-geometry");
const PARTS_FOLDER = "parts";
const SUBPARTS_FOLDER = "s";
const PART_FILE = /\.dat$/iu;
const LDRAW_NAMESPACE = "ldraw:";

const END_FACE_RULE =
  "a part is listed when the face rule that finds a catalog piece's ends (brick_compile end_faces_of, over the part's own placement tree) finds at least one end face, and its placed catalog track is every catalog track piece its placement tree places, top-most only, at its exact y-up matrix; every file in parts/ and parts/s/ of the pinned library is surveyed, a model reads a part that places catalog track as those pieces, and an import tries the other listed parts, the unreadable ones and every custom part as track";

interface SurveyRow {
  readonly part: string;
  readonly faceEnds?: number;
  readonly placed?: PlacedCatalogTrack["pieces"];
  readonly error?: string;
  readonly subplacements?: ReadonlyArray<unknown>;
  readonly looseRail?: boolean;
  readonly refusal?: string;
}

async function partNames(libraryRoot: string): Promise<ReadonlyArray<string>> {
  const named = async (folder: string, prefix: string): Promise<ReadonlyArray<string>> =>
    (await readdir(join(libraryRoot, folder), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && PART_FILE.test(entry.name))
      .map((entry) => `${prefix}${entry.name.replace(PART_FILE, "")}`);
  return [
    ...(await named(PARTS_FOLDER, "")),
    ...(await named(join(PARTS_FOLDER, SUBPARTS_FOLDER), `${SUBPARTS_FOLDER}/`)),
  ].toSorted();
}

function surveyShard(
  request: { readonly roots: ReadonlyArray<string>; readonly catalogParts: ReadonlyArray<string> },
  parts: ReadonlyArray<string>,
): Promise<ReadonlyArray<SurveyRow>> {
  return new Promise((resolve, reject) => {
    const child = spawn(TRACK_GEOMETRY, [], { stdio: ["pipe", "pipe", "inherit"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`track-geometry exited with ${code} surveying end faces`));
        return;
      }
      resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as ReadonlyArray<SurveyRow>);
    });
    child.stdin.end(JSON.stringify(withMeasuredRails({ op: "library-survey", ...request, parts })));
  });
}

function partId(name: string): string {
  return `${LDRAW_NAMESPACE}${name.replaceAll("/", "-")}`;
}

function libraryReference(id: string): string {
  if (!id.startsWith(LDRAW_NAMESPACE)) throw new Error(`${id} is no LDraw library part`);
  return id.slice(LDRAW_NAMESPACE.length);
}

export interface SurveyInputs {
  readonly libraryRoot: string;
  readonly ldraw: BundleSource;
  readonly catalogParts: ReadonlyArray<string>;
  readonly shards: number;
}

export async function surveyEndFaces(inputs: SurveyInputs): Promise<LibraryEndFaces> {
  const catalog = new Set(inputs.catalogParts);
  const names = await partNames(inputs.libraryRoot);
  const size = Math.ceil(names.length / inputs.shards);
  const request = {
    roots: [inputs.libraryRoot],
    catalogParts: [...catalog].map(libraryReference),
  };
  const rows = (
    await Promise.all(
      Array.from({ length: inputs.shards }, (_, shard) =>
        surveyShard(request, names.slice(shard * size, (shard + 1) * size)),
      ),
    )
  ).flat();
  return {
    ldraw: inputs.ldraw,
    rule: END_FACE_RULE,
    surveyed: names.length,
    parts: rows.filter((row) => (row.faceEnds ?? 0) > 0).map((row) => partId(row.part)),
    unreadable: rows.flatMap((row) =>
      row.error === undefined ? [] : [{ part: partId(row.part), error: row.error }],
    ),
    subplacements: rows.flatMap((row) =>
      row.subplacements === undefined || row.subplacements.length === 0
        ? []
        : [{ part: partId(row.part), placements: row.subplacements }],
    ),
    looseRails: rows.filter((row) => row.looseRail === true).map((row) => partId(row.part)),
    refusals: rows.flatMap((row) =>
      row.refusal === undefined ? [] : [{ part: partId(row.part), reason: row.refusal }],
    ),
    placed: rows.flatMap((row) => {
      const part = partId(row.part);
      const pieces = row.placed ?? [];
      if (catalog.has(part) || pieces.length === 0) return [];
      return [{ part, pieces: pieces.map((piece) => ({ ...piece, part: partId(piece.part) })) }];
    }),
  };
}
