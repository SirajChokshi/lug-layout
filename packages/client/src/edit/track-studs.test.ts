import { AXIS_NEG_Y, GENDER_FEMALE, type ModelConnectors } from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { expect, it } from "vitest";
import { importUsersBricks, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { takesStudAt } from "./track-studs.ts";

const MY_PLATFORM = "my-platform.ldr";
const NINE_VOLT_STRAIGHT = "ldraw:74746";
const ORIGIN_INTS = 3;
const ONE_SIXTEENTH = 1;
const HALF_STUD_SIXTEENTHS = (STUD_LDU / 2) * SIXTEENTHS_PER_LDU;
const ONE_PLATE_UP = { x: 0, z: 0, yPlates: 1, rot: 0 };

function firstAntiStud(model: ModelConnectors): readonly [number, number, number] {
  for (let c = 0; c < model.count; c++) {
    if (model.gender[c] !== GENDER_FEMALE || model.axis[c] !== AXIS_NEG_Y) continue;
    const at = c * ORIGIN_INTS;
    return [model.origin[at] ?? 0, model.origin[at + 1] ?? 0, model.origin[at + 2] ?? 0];
  }
  throw new Error("the model has no downward female connector");
}

it("takes a laid 9V straight's sleeper stud with a user's platform only where one of the platform's own downward anti-studs stands at exactly that stud's x and z: one sixteenth or half a stud off in x or in z, it takes none", async () => {
  const { editor } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const platform = await importUsersBricks(editor, MY_PLATFORM, [
    "1 15 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat",
  ]);
  await editor["trackWorld"].loadSupport();
  const support = editor["trackWorld"].support();
  const straight = editor["trackWorld"]
    .pieceCatalog()
    .findIndex((piece) => piece.id === NINE_VOLT_STRAIGHT);
  const sleeperStud = support?.surfaceStuds(straight)?.shape[0];
  if (sleeperStud === undefined) throw new Error("the 9V straight has no sleeper studs");
  await chosen(editor, platform);
  const held = editor["active"];
  if (!held) throw new Error("the editor holds nothing");
  const { model } = editor["connectedOf"](held);
  const [x16, y16, z16] = firstAntiStud(model);
  const studBase16 = y16 + ONE_PLATE_UP.yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU;
  const takesStudOffBy = (dx16: number, dz16: number) =>
    takesStudAt(
      model,
      editor["mating"],
      ONE_PLATE_UP,
      x16 + dx16,
      z16 + dz16,
      studBase16,
      sleeperStud,
    );

  expect({
    atTheAntiStud: takesStudOffBy(0, 0),
    aSixteenthOffInX: takesStudOffBy(ONE_SIXTEENTH, 0),
    aSixteenthOffInZ: takesStudOffBy(0, ONE_SIXTEENTH),
    halfAStudOffInX: takesStudOffBy(HALF_STUD_SIXTEENTHS, 0),
    halfAStudOffInZ: takesStudOffBy(0, HALF_STUD_SIXTEENTHS),
  }).toEqual({
    atTheAntiStud: true,
    aSixteenthOffInX: false,
    aSixteenthOffInZ: false,
    halfAStudOffInX: false,
    halfAStudOffInZ: false,
  });
}, 120_000);
