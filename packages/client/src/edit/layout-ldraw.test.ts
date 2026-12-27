import { expect, it } from "vitest";
import { layoutLdrawInput, type LayoutLdrawSource } from "./layout-ldraw.ts";

const HEADER = { worldName: "Yard", disclaimer: "Unofficial.", credits: "Parts by LDraw." };

function placed(name: string | null, group: number | null): LayoutLdrawSource["models"][number] {
  const handle = { refId: 1, colorId: 4, x: 0, z: 0, yPlates: 0, rot: 0, layer: 0, name, group };
  return { handle, placeable: { frameShift: [0, 0, 0] } } as never;
}

async function notesFor(models: LayoutLdrawSource["models"]): Promise<ReadonlyArray<string>> {
  const layers = { layers: [{ id: 0, name: "Ground", visible: true }] };
  const source = { models, track: [], layers, trains: 0, unloaded: 0 } as never;
  const catalog = {
    isThirdParty: () => false,
    modelFile: async () => ({ kind: "part", path: "parts/3001.dat" }),
  } as never;
  const colors = { definedColor: () => null } as never;
  return (await layoutLdrawInput(HEADER, source, catalog, [], colors, "yard")).notes;
}

it("says in the exported file that model names and groups are left out", async () => {
  const plain = ["Exported from Brick Railroad.", HEADER.disclaimer, HEADER.credits];

  expect(await notesFor([placed(null, null)])).toEqual(plain);
  expect(await notesFor([placed("Station", 3), placed("Shed", 3), placed(null, null)])).toEqual([
    ...plain.slice(0, 2),
    "2 names given to models aren't in this file.",
    "Groups of models aren't in this file.",
    HEADER.credits,
  ]);
});
