import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LibraryEndFaces,
  OmrShapesFile,
  type OmrLibraryPin,
  type TrackCatalog,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";
import { byCodePoints } from "../code-point-order.ts";
import { nativeFailure } from "../native-failure.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SHAPES_BINARY = "model-shapes";
const OUTPUT_LIMIT = 1 << 30;
const LDRAW_NAMESPACE = "ldraw:";

const ShapesOutput = v.object({
  models: v.array(
    v.object({ name: v.string(), shape: OmrShapesFile.entries.models.value.entries.shape }),
  ),
});

export interface ShapeSources {
  readonly trackCatalog: TrackCatalog;
  readonly endFacesPath: string;
}

export interface ShapeRules {
  readonly authoredPoseParts: ReadonlyArray<string>;
}

function reference(partId: string): string {
  return partId.startsWith(LDRAW_NAMESPACE) ? partId.slice(LDRAW_NAMESPACE.length) : partId;
}

export async function shapeRules({
  trackCatalog,
  endFacesPath,
}: ShapeSources): Promise<ShapeRules> {
  const endFaces = decodedOrThrow(
    decode(LibraryEndFaces, JSON.parse(await readFile(endFacesPath, "utf8"))),
    endFacesPath,
  );
  const poseParts = new Set([
    ...trackCatalog.pieces.map((piece) => reference(piece.part)),
    ...endFaces.placed.map(({ part }) => reference(part)),
  ]);
  return {
    authoredPoseParts: [...poseParts].toSorted(byCodePoints),
  };
}

let built = false;

function binary(): string {
  if (!built) {
    const result = spawnSync(
      "cargo",
      ["build", "--release", "--quiet", "-p", "brick-compile-cli", "--bin", SHAPES_BINARY],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );
    if (result.status !== 0) {
      throw new Error(`building ${SHAPES_BINARY} exited with ${result.status ?? result.signal}`);
    }
    built = true;
  }
  return join(REPO_ROOT, "target", "release", SHAPES_BINARY);
}

export function deriveOmrShapes(
  pin: OmrLibraryPin,
  directory: string,
  rules: ShapeRules,
): OmrShapesFile {
  const files = Object.keys(pin.files).toSorted(byCodePoints);
  const result = spawnSync(binary(), [], {
    input: JSON.stringify({
      authoredPoseParts: rules.authoredPoseParts,
      models: files.map((file) => ({ name: file, path: join(directory, file) })),
    }),
    encoding: "utf8",
    maxBuffer: OUTPUT_LIMIT,
  });
  if (result.status !== 0) throw nativeFailure(SHAPES_BINARY, result);
  const output = decodedOrThrow(decode(ShapesOutput, JSON.parse(result.stdout)), SHAPES_BINARY);
  const models: Record<string, { sha256: string; shape: string | null }> = {};
  for (const { name, shape } of output.models) {
    const pinned = pin.files[name];
    if (pinned === undefined)
      throw new Error(`${SHAPES_BINARY} shaped ${name}, which isn't pinned`);
    models[name] = { sha256: pinned.sha256, shape };
  }
  return {
    authoredPoseParts: rules.authoredPoseParts.toSorted(byCodePoints),
    models,
  };
}

export function omrShapesDrift(pinned: OmrShapesFile, rules: ShapeRules): string | null {
  return JSON.stringify(pinned.authoredPoseParts) === JSON.stringify(rules.authoredPoseParts)
    ? null
    : "omr-shapes.json was shaped with other track pose parts";
}

export async function readOmrShapes(path: string): Promise<OmrShapesFile> {
  return decodedOrThrow(decode(OmrShapesFile, JSON.parse(await readFile(path, "utf8"))), path);
}

export function omrShapesText(shapes: OmrShapesFile): string {
  return `${JSON.stringify(shapes, null, 2)}\n`;
}
