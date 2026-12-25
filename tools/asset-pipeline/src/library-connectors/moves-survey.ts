import type { BundleSource, LibraryMoves } from "@brr/schema/bundle";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { nativeTrack } from "../track/native-track.ts";
import { PART_FILE, partId, PARTS_FOLDER } from "./end-face-survey.ts";

export const LIBRARY_MOVES = "tools/asset-pipeline/library-moves.json";

const MOVE_RULE =
  "a part is listed when its file in parts/ of the pinned library is a ~Moved to stub that only renumbers (brick_compile moves::moved_to: exactly one part reference, colour 16, at identity, no geometry of its own, naming the part its title names), and movedTo is where its chain of such stubs ends; a stub that turns, shifts or recolours the part it moved to isn't followed, nor is a chain that loops";

interface MoveRow {
  readonly part: string;
  readonly movedTo: string;
}

async function partNames(libraryRoot: string): Promise<ReadonlyArray<string>> {
  return (await readdir(join(libraryRoot, PARTS_FOLDER), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && PART_FILE.test(entry.name))
    .map((entry) => entry.name.replace(PART_FILE, "").toLowerCase())
    .toSorted();
}

export async function surveyMoves(inputs: {
  readonly libraryRoot: string;
  readonly ldraw: BundleSource;
}): Promise<LibraryMoves> {
  const names = await partNames(inputs.libraryRoot);
  const rows = nativeTrack({
    op: "library-moves",
    roots: [inputs.libraryRoot],
    parts: names,
  }) as ReadonlyArray<MoveRow>;
  return {
    ldraw: inputs.ldraw,
    rule: MOVE_RULE,
    surveyed: names.length,
    moves: rows.map((row) => ({ part: partId(row.part), movedTo: partId(row.movedTo) })),
  };
}
