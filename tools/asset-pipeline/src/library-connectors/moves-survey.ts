import type { BundleSource, LibraryMoves } from "@brr/schema/bundle";
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const LIBRARY_MOVES = "tools/asset-pipeline/library-moves.json";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TRACK_GEOMETRY = join(REPO_ROOT, "target", "release", "track-geometry");
const PARTS_FOLDER = "parts";
const PART_FILE = /\.dat$/iu;
const LDRAW_NAMESPACE = "ldraw:";

const MOVE_RULE =
  "a part is listed when its file in parts/ of the pinned library is a ~Moved to stub that only renumbers (brick_compile moves::moved_to: exactly one part reference, colour 16, at identity, no geometry of its own, naming the part its title names), and movedTo is where its chain of such stubs ends; a stub that turns, shifts or recolours the part it moved to isn't followed, nor is a chain that loops";

interface MoveRow {
  readonly part: string;
  readonly movedTo: string;
}

function partId(name: string): string {
  return `${LDRAW_NAMESPACE}${name.replaceAll("/", "-")}`;
}

async function partNames(libraryRoot: string): Promise<ReadonlyArray<string>> {
  return (await readdir(join(libraryRoot, PARTS_FOLDER), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && PART_FILE.test(entry.name))
    .map((entry) => entry.name.replace(PART_FILE, "").toLowerCase())
    .toSorted();
}

function movesOf(
  roots: ReadonlyArray<string>,
  parts: ReadonlyArray<string>,
): Promise<ReadonlyArray<MoveRow>> {
  return new Promise((resolve, reject) => {
    const child = spawn(TRACK_GEOMETRY, [], { stdio: ["pipe", "pipe", "inherit"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`track-geometry exited with ${code} surveying moves`));
        return;
      }
      resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as ReadonlyArray<MoveRow>);
    });
    child.stdin.end(JSON.stringify({ op: "library-moves", roots, parts }));
  });
}

export async function surveyMoves(inputs: {
  readonly libraryRoot: string;
  readonly ldraw: BundleSource;
}): Promise<LibraryMoves> {
  const names = await partNames(inputs.libraryRoot);
  const rows = await movesOf([inputs.libraryRoot], names);
  return {
    ldraw: inputs.ldraw,
    rule: MOVE_RULE,
    surveyed: names.length,
    moves: rows.map((row) => ({ part: partId(row.part), movedTo: partId(row.movedTo) })),
  };
}
