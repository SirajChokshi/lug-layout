import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const ZOOM_OUT = 400;
const COUNTED_CALLS = ["linkProgram", "compileShader", "createBuffer", "deleteBuffer"] as const;

type CountedCall = (typeof COUNTED_CALLS)[number];
type CallCounts = Readonly<Record<CountedCall, number>>;

interface CustomModule {
  readonly name: string;
  readonly lines: ReadonlyArray<string>;
  readonly at: LatticePoint;
}

const MODULES: ReadonlyArray<CustomModule> = [
  {
    name: "my-garden-corner.ldr",
    at: { x: -400, z: 0 },
    lines: [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
      "1 4 -40 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 40 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 47 -40 -24 40 1 0 0 0 1 0 0 0 1 3065.dat",
      "1 72 40 -8 40 1 0 0 0 1 0 0 0 1 3070b.dat",
    ],
  },
  {
    name: "my-signal-hut.ldr",
    at: { x: 400, z: 0 },
    lines: [
      "1 71 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
      "1 14 -40 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
      "1 1 40 -24 0 1 0 0 0 1 0 0 0 1 3004.dat",
      "1 0 40 -48 0 1 0 0 0 1 0 0 0 1 3004.dat",
      "1 36 0 -8 40 1 0 0 0 1 0 0 0 1 3070b.dat",
    ],
  },
];

function moduleText({ name, lines }: CustomModule): string {
  return [
    `0 ${name}, a user's own module built for the group edit test`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

function countGlCalls(names: ReadonlyArray<string>): void {
  const counts: Record<string, number> = {};
  const proto = WebGL2RenderingContext.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  for (const name of names) {
    const original = proto[name];
    if (!original) continue;
    counts[name] = 0;
    proto[name] = function (this: unknown, ...args: unknown[]) {
      counts[name] = (counts[name] ?? 0) + 1;
      return original.apply(this, args);
    };
  }
  Object.defineProperty(window, "glCallCounts", { value: counts });
}

async function callCounts(page: Page): Promise<CallCounts> {
  return page.evaluate(
    (names) => {
      const counts = Reflect.get(window, "glCallCounts") as Record<string, number>;
      return Object.fromEntries(names.map((name) => [name, counts[name] ?? 0])) as CallCounts;
    },
    [...COUNTED_CALLS],
  );
}

async function drawnFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        let left = 4;
        const step = (): void => {
          left -= 1;
          if (left === 0) done();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
}

test("turning and nudging a selected group of imported models compiles no shader program and creates no GPU buffer once warm, and undoing both gives back every GPU buffer they took", async ({
  page,
}) => {
  await page.addInitScript(countGlCalls, [...COUNTED_CALLS]);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const items: string[] = [];
  for (const module of MODULES) {
    const file = test.info().outputPath(module.name);
    await writeFile(file, moduleText(module));
    const imported = await editor.importModel(file);
    expect(imported.status, imported.text).toBe("placeable");
    items.push(imported.item);
  }
  await editor.zoom(ZOOM_OUT);
  for (const [k, module] of MODULES.entries()) await editor.placeAt(items[k] ?? "", module.at);
  await editor.escape();
  for (const [k, module] of MODULES.entries()) {
    if (k === 0) await editor.clickAt(module.at);
    else await editor.shiftClickAt(module.at);
  }
  expect(await editor.selectionCount()).toBe(MODULES.length);
  const placed = await editor.poses();
  await editor.waitForFarTierAndMeshesSettled();
  await editor.press("r");
  await expect.poll(() => editor.poses()).not.toEqual(placed);
  await editor.undo();
  await expect.poll(() => editor.poses()).toEqual(placed);
  await editor.waitForFarTierAndMeshesSettled();
  await drawnFrames(page);
  const before = await callCounts(page);

  await editor.press("r");
  await expect.poll(() => editor.poses()).not.toEqual(placed);
  const turned = await editor.poses();
  await editor.press("ArrowRight");
  await expect.poll(() => editor.poses()).not.toEqual(turned);
  const nudged = await editor.poses();
  await drawnFrames(page);
  const afterEdits = await callCounts(page);
  await editor.undo();
  await expect.poll(() => editor.poses()).toEqual(turned);
  await editor.undo();
  await expect.poll(() => editor.poses()).toEqual(placed);
  await drawnFrames(page);
  const afterUndo = await callCounts(page);

  expect({
    turnedAndNudged: [turned, nudged].map(
      (poses) => JSON.stringify(poses) !== JSON.stringify(placed),
    ),
    programsLinked: afterEdits.linkProgram - before.linkProgram,
    shadersCompiled: afterEdits.compileShader - before.compileShader,
    buffersCreated: afterEdits.createBuffer - before.createBuffer,
    restored: await editor.poses(),
    buffersKept:
      afterUndo.createBuffer - before.createBuffer - (afterUndo.deleteBuffer - before.deleteBuffer),
  }).toEqual({
    turnedAndNudged: [true, true],
    programsLinked: 0,
    shadersCompiled: 0,
    buffersCreated: 0,
    restored: placed,
    buffersKept: 0,
  });
});
