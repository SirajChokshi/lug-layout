import { readFile, writeFile } from "node:fs/promises";
import { LibraryMoves } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";

const ManifestParts = v.looseObject({
  parts: v.array(v.looseObject({ id: v.string() })),
});

export async function readLibraryMoves(path: string): Promise<LibraryMoves> {
  return decodedOrThrow(decode(LibraryMoves, JSON.parse(await readFile(path, "utf8"))), path);
}

export async function attachMovedFrom(manifestPath: string, moves: LibraryMoves): Promise<void> {
  const manifest = decodedOrThrow(
    decode(ManifestParts, JSON.parse(await readFile(manifestPath, "utf8"))),
    manifestPath,
  );
  const movedFrom = Map.groupBy(moves.moves, (move) => move.movedTo);
  const parts = manifest.parts.map((part) => {
    const from = movedFrom.get(part.id);
    return from === undefined
      ? part
      : { ...part, movedFrom: from.map((move) => move.part).toSorted() };
  });
  await writeFile(manifestPath, `${JSON.stringify({ ...manifest, parts }, null, 2)}\n`);
}
