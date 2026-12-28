import { expect, it } from "vitest";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const STUD_LDU = 20;
const STRAIGHT_STUDS = 16;
const JOIN_X = 40 * STUD_LDU;
const OTHER_ROW_Z = 20 * STUD_LDU;

it("joins a dragged group only to laid track outside it, though the drag before it found the join while that piece stayed behind", async () => {
  const { editor, backend } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor container built another editor");
  const straightLdu = STRAIGHT_STUDS * STUD_LDU;
  const spur = await importUsersBricks(editor, "my-spur.ldr", [
    "1 0 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    `1 0 ${straightLdu} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 4 ${straightLdu / 2} -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
  ]);
  const blocker = await importUsersBricks(editor, "my-blocker.ldr", [
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  editor.chooseItem(trackToolId("ldraw:74746"));
  for (const z of [0, OTHER_ROW_Z]) {
    backend.aim(JOIN_X, z);
    editor.dragStart(0, 0);
    backend.aim(JOIN_X + 12 * STUD_LDU, z);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    editor.dropTrackEnd();
  }
  editor.chooseItem(null);
  editor.setPlacementMode("precise");
  const spurX = JOIN_X - (STRAIGHT_STUDS + 2) * STUD_LDU;
  await placeAt(editor, backend, spur, spurX, 0);
  await placeAt(editor, backend, blocker, JOIN_X + (STRAIGHT_STUDS + 3) * STUD_LDU, OTHER_ROW_Z);
  editor.setPlacementMode("assist");

  const grabX = spurX + straightLdu / 2;
  const dragged = (pieceZ: number): number | undefined => {
    editor.chooseItem(null);
    backend.aim(grabX, 0);
    editor.click(0, 0, 0);
    backend.aim(JOIN_X + 8 * STUD_LDU, pieceZ);
    editor.toggleSelected(0, 0);
    expect(editor.snapshot().selection?.members).toHaveLength(2);
    backend.aim(grabX, 0);
    editor.selectDragStart(0, 0, false);
    backend.aim(grabX - STUD_LDU, 0);
    editor.selectDragMove(0, 0);
    const held = editor["gesture"];
    const x = held?.kind === "move" ? held.placement?.modelPoses[0]?.x : undefined;
    editor.cancelGesture();
    return x;
  };

  expect([dragged(OTHER_ROW_Z), dragged(0)]).toEqual([spurX - STUD_LDU, spurX - STUD_LDU]);
}, 120_000);
