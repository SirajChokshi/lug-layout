import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import { afterEach, expect, it } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { startAimedEditor, type AimedBackend } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const BASEPLATE = "ldraw:3811@2";
const TRACK_TOOL = trackToolId("ldraw:74746");
const STRAIGHT_LDU = 16 * STUD_LDU;
const RISE_PLATES = 2;
const TOP_PLATES = 6;
const RAMP_PIECES = 3;
const WHOLE_CLOCK_MS = 1000;
const DRAG_WINDOWS = { windowCalls: 32, warmWindows: 140, windows: 7 };
const QUIET_WINDOW: HeapAllocation = { young: 0, old: 0, collections: 0 };
const QUIET_WINDOWS = Array.from({ length: DRAG_WINDOWS.windows }, () => QUIET_WINDOW);
const TIMEOUT_MS = 120_000;

afterEach(() => {
  Reflect.deleteProperty(performance, "now");
});

function myPier(plates: number): string {
  const lines = [
    `0 My ${plates}-plate pier`,
    `0 Name: my-pier-${plates}.ldr`,
    "0 Author: A Builder",
  ];
  for (let plate = 1; plate <= plates; plate++) {
    lines.push(`1 7 0 ${-8 * (plate - 1)} 0 1 0 0 0 1 0 0 0 1 3020.dat`);
  }
  return lines.join("\n") + "\n";
}

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function dragTrack(editor: Editor, backend: AimedBackend, fromX: number, toX: number): void {
  backend.aim(fromX, 0);
  editor.pointerMove(0, 0);
  expect(editor.dragStart(0, 0)).toBe(true);
  backend.aim(toX, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
}

async function piersPlaced(editor: Editor): Promise<void> {
  await expectWhenNotified(editor, () => expect(editor.snapshot().track?.placingPiers).toBe(false));
}

it(
  "drags a ramp over a user's own piers placed first, allocating nothing in either generation and collecting nothing once warm",
  async () => {
    const { editor, backend } = await startAimedEditor();
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    editor.setPlacementMode("precise");
    for (const x of [-32, 0, 32]) {
      for (const z of [-32, 0, 32])
        await placeAt(editor, backend, BASEPLATE, x * STUD_LDU, z * STUD_LDU);
    }
    editor.chooseItem(TRACK_TOOL);
    editor.setTrackRampPlates(RISE_PLATES);
    dragTrack(editor, backend, -3 * STRAIGHT_LDU, -2 * STRAIGHT_LDU);
    await piersPlaced(editor);
    editor.raiseTrack(TOP_PLATES);
    dragTrack(editor, backend, -2 * STRAIGHT_LDU, STRAIGHT_LDU);
    await piersPlaced(editor);
    const dump = editor.dump();
    const sites = dump.placements.refId.flatMap((ref, i) =>
      dump.refs[ref]?.startsWith("import:")
        ? [
            {
              x: dump.placements.x[i] ?? 0,
              z: dump.placements.z[i] ?? 0,
              rot: dump.placements.rot[i] ?? 0,
            },
          ]
        : [],
    );
    sites.sort((a, b) => a.x - b.x);
    editor.undo(0);
    await piersPlaced(editor);
    for (const [index, site] of sites.entries()) {
      const plates = RISE_PLATES * (index + 1);
      const name = `my-pier-${plates}.ldr`;
      await editor.importModelFile({
        name,
        bytes: new TextEncoder().encode(myPier(plates)),
      });
      await expectWhenNotified(editor, () =>
        expect(editor.snapshot().modelImport?.item ?? "").not.toBe(""),
      );
      const item = editor.snapshot().modelImport?.item ?? "";
      await chosen(editor, item);
      for (let r = 0; r < site.rot; r++) editor.rotate(0, 1);
      await placeAt(editor, backend, item, site.x, site.z);
    }
    editor.chooseItem(TRACK_TOOL);
    backend.aim(-2 * STRAIGHT_LDU, 0);
    editor.pointerMove(0, 0);
    expect(editor.dragStart(0, 0)).toBe(true);
    const drawing = editor["trackWorld"].drawing();
    if (!drawing) throw new Error("no track drawing");
    backend.aim(STRAIGHT_LDU, 0);
    editor["groundHit"](0, 0);
    const reaches = [editor["hitX"], editor["hitX"] + 2];
    let step = 0;
    const move = (): void => {
      drawing.moveDrag(reaches[step % 2] ?? 0, editor["hitZ"]);
      step++;
    };
    move();
    const laid = drawing.dragView()?.pieces ?? 0;
    Object.defineProperty(performance, "now", { configurable: true, value: () => WHOLE_CLOCK_MS });
    const windows = allocationWindows(move, DRAG_WINDOWS);
    editor.dragEnd(0, 0, 0);

    expect({
      sites: sites.length,
      laid,
      windows,
    }).toEqual({
      sites: RAMP_PIECES,
      laid: RAMP_PIECES,
      windows: QUIET_WINDOWS,
    });
  },
  TIMEOUT_MS,
);
