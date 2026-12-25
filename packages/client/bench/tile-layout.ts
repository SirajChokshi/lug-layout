import type { AimedBackend } from "../src/edit/headless-editor.test-support.ts";
import type { IEditor } from "../src/edit/editor.ts";
import type { Placeable } from "../src/edit/placeable.ts";

export const TILE_LDU = 640;
export const HALF_TILE_LDU = TILE_LDU / 2;
const SET_EVERY_TILES = 2;
export const TRACK_ITEM = "track:ldraw:74746";
export const SETS: ReadonlyArray<string> = [
  "omr:10264-1",
  "omr:10185-1",
  "omr:10218-1",
  "omr:10190-1",
  "omr:7936-1",
  "omr:10205-1",
];

export function tileCentre(index: number): number {
  return index * TILE_LDU + HALF_TILE_LDU;
}

export function setsByTile(tiles: number): ReadonlyMap<number, string> {
  const sets = new Map<number, string>();
  let set = 0;
  for (let row = 0; row < tiles; row += SET_EVERY_TILES) {
    for (let column = 0; column < tiles; column++) {
      if ((row / SET_EVERY_TILES + column) % 2 !== 0) continue;
      sets.set(row * tiles + column, SETS[set % SETS.length] ?? "");
      set++;
    }
  }
  return sets;
}

export function liesInBaseplateLayer(placeable: Placeable): boolean {
  return placeable.slabBoxes.length > 0;
}

export function layTrack(
  editor: IEditor,
  backend: AimedBackend,
  fromX: number,
  toX: number,
  z: number,
): void {
  editor.chooseItem(TRACK_ITEM);
  backend.aim(fromX, z);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let x = fromX + TILE_LDU / 4; x <= toX; x += TILE_LDU / 4) {
    backend.aim(x, z);
    editor.dragMove(0, 0);
  }
  const before = editor.snapshot().track?.pieces ?? 0;
  editor.dragEnd(0, 0, 0);
  if ((editor.snapshot().track?.pieces ?? 0) <= before) {
    throw new Error(
      `track from ${fromX} to ${toX} at ${z} laid nothing: ${editor.lastRefusal?.reason}`,
    );
  }
}

export function placedPartsOf(editor: IEditor): number {
  const parts = new Map(editor.snapshot().catalog.map((item) => [item.id, item.parts]));
  const { refs, placements } = editor.dump();
  let total = 0;
  for (let i = 0; i < placements.refId.length; i++) {
    total += parts.get(refs[placements.refId[i] ?? 0] ?? "") ?? 0;
  }
  return total;
}
