import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const FIGURE_AT: LatticePoint = { x: 0, z: 0 };
const OVERVIEW_ZOOM = 120;
const TILTS_TOWARD_TOP_DOWN = 3;
const TILT_STEP_PX = 52;
const ZOOM_IN_STEPS = 6;
const ZOOM_IN_STEP = -120;
const SHOULDER_DEPTH = 10;
const PROBE_STEPS = 6;
const SIDE_INSET = 4;
const FIGURE = [
  "1 0 0 -40 0 1 0 0 0 1 0 0 0 1 3815.dat",
  "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3817.dat",
  "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3816.dat",
  "1 4 0 -72 0 1 0 0 0 1 0 0 0 1 973.dat",
];

async function tiltTowardTopDown(page: Page): Promise<void> {
  const box = await page.locator("canvas.scene").boundingBox();
  if (!box) throw new Error("the scene canvas has no box to drag the view from");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x, y + TILTS_TOWARD_TOP_DOWN * TILT_STEP_PX, {
    steps: TILTS_TOWARD_TOP_DOWN,
  });
  await page.mouse.up({ button: "right" });
}

function usersFile(name: string, lines: ReadonlyArray<string>): string {
  return [
    `0 ${name}, a user's own figure part`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

async function seatArm(
  page: Page,
  armLines: ReadonlyArray<string>,
  side: "minX" | "maxX",
  turns = 0,
) {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  const torsoFile = test.info().outputPath("my-standing-torso.ldr");
  const armFile = test.info().outputPath("my-arm.ldr");
  await writeFile(torsoFile, usersFile("my-standing-torso.ldr", FIGURE));
  await writeFile(armFile, usersFile("my-arm.ldr", armLines));
  await editor.placeAt(BASEPLATE, FIGURE_AT);
  await editor.escape();
  const torso = await editor.importModel(torsoFile);
  expect(torso.status, torso.text).toBe("placeable");
  await editor.placeAt(torso.item, FIGURE_AT);
  await editor.escape();
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoomAt(FIGURE_AT, ZOOM_IN_STEP);
  const placed = (await editor.footprints()).find((f) => f.ref === torso.item);
  if (!placed) throw new Error("the torso was not placed");
  const { box } = placed;
  const arm = await editor.importModel(armFile);
  expect(arm.status, arm.text).toBe("placeable");
  await editor.choose(arm.item);
  for (let turn = 0; turn < turns; turn++) await page.keyboard.press("r");

  const x = side === "minX" ? box.minX + SIDE_INSET : box.maxX - SIDE_INSET;
  const z = (box.minZ + box.maxZ) / 2;
  for (let i = 0; i <= PROBE_STEPS; i++) {
    const point = await editor.screenOfPoint(x, box.maxY - SHOULDER_DEPTH - (i * STUD) / 4, z);
    await page.mouse.move(point.sx, point.sy);
    const seated = await expect
      .poll(
        async () => {
          await page.mouse.move(point.sx + 1, point.sy);
          await page.mouse.move(point.sx, point.sy);
          const hover = await editor.hoverIn("assist");
          return hover.placement?.accepted === true && hover.placement.joints > 0;
        },
        { timeout: 8_000 },
      )
      .toBe(true)
      .then(
        () => true,
        () => false,
      );
    if (!seated) continue;
    const chip = page.locator(".placement-chip");
    await expect(chip).not.toContainText("Stands loose");
    await expect(chip).toContainText("my-standing-torso.ldr");
    await page.mouse.click(point.sx, point.sy);
    await expect.poll(async () => (await editor.footprints()).length).toBe(3);
    const checks = page.locator("details.layout-checks");
    await expect(checks.locator("button.plan-issue").filter({ hasText: "my-arm.ldr" })).toHaveCount(
      0,
    );
    await expect(checks).not.toContainText(/my-arm\.ldr.*isn't held/u);
    const armPlaced = (await editor.footprints()).find(
      (f) => f.ref !== torso.item && f.ref !== BASEPLATE,
    );
    if (!armPlaced) throw new Error("the arm was not placed");
    return { editor, torso: box, arm: armPlaced.box, armItem: armPlaced.ref, source: arm.item };
  }
  throw new Error("the arm never seated on the torso's shoulder");
}

test("a user's own right arm seats on the slanted shoulder of a user's own standing torso", async ({
  page,
}) => {
  const { editor, torso, arm, armItem, source } = await seatArm(
    page,
    ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"],
    "maxX",
  );
  expect(armItem).not.toBe(source);
  expect(arm.maxX).toBeGreaterThan(torso.maxX);
  expect(arm.minY).toBeGreaterThan(torso.minY);
  expect(arm.maxY).toBeLessThanOrEqual(torso.maxY + STUD);

  await editor.escape();
  await editor.undo();
  await expect.poll(async () => (await editor.footprints()).length).toBe(2);
  await editor.reload();
  await page.getByRole("button", { name: "my-arm.ldr slot 3" }).click();
  const x = torso.maxX - SIDE_INSET;
  const z = (torso.minZ + torso.maxZ) / 2;
  const point = await editor.screenOfPoint(x, torso.maxY - SHOULDER_DEPTH, z);
  await page.mouse.move(point.sx, point.sy);
  await expect
    .poll(
      async () => {
        await page.mouse.move(point.sx + 1, point.sy);
        await page.mouse.move(point.sx, point.sy);
        const hover = await editor.hoverIn("assist");
        return hover.placement?.accepted === true && hover.placement.joints > 0;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  await page.mouse.click(point.sx, point.sy);
  await expect.poll(async () => (await editor.footprints()).length).toBe(3);
  const again = (await editor.footprints()).find(
    (f) => f.ref !== BASEPLATE && f.box.maxX > torso.maxX,
  );
  for (const key of ["minX", "minY", "minZ", "maxX", "maxY", "maxZ"] as const) {
    expect(again?.box[key]).toBeCloseTo(arm[key], 6);
  }
});

test("a user's own left arm seats on the other slanted shoulder of a user's own standing torso", async ({
  page,
}) => {
  const { torso, arm, armItem, source } = await seatArm(
    page,
    ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3818.dat"],
    "minX",
  );
  expect(armItem).not.toBe(source);
  expect(arm.minX).toBeLessThan(torso.minX);
  expect(arm.minY).toBeGreaterThan(torso.minY);
  expect(arm.maxY).toBeLessThanOrEqual(torso.maxY + STUD);
});

test("a user's own arm held half way round keeps that roll and is refused where it overlaps the torso", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  const torsoFile = test.info().outputPath("my-standing-torso.ldr");
  const armFile = test.info().outputPath("my-arm.ldr");
  await writeFile(torsoFile, usersFile("my-standing-torso.ldr", FIGURE));
  await writeFile(
    armFile,
    usersFile("my-arm.ldr", [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat",
      "1 14 -5 18.8839 -9.8839 1 0 0 0 0.70710678 -0.70710678 0 0.70710678 0.70710678 3820.dat",
    ]),
  );
  await editor.placeAt(BASEPLATE, FIGURE_AT);
  await editor.escape();
  const torso = await editor.importModel(torsoFile);
  expect(torso.status, torso.text).toBe("placeable");
  await editor.placeAt(torso.item, FIGURE_AT);
  await editor.escape();
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoomAt(FIGURE_AT, ZOOM_IN_STEP);
  const placed = (await editor.footprints()).find((f) => f.ref === torso.item);
  if (!placed) throw new Error("the torso was not placed");
  const { box } = placed;
  const arm = await editor.importModel(armFile);
  expect(arm.status, arm.text).toBe("placeable");
  await editor.choose(arm.item);
  await page.keyboard.press("r");
  await page.keyboard.press("r");
  const x = box.maxX - SIDE_INSET;
  const z = (box.minZ + box.maxZ) / 2;
  let refusedSeats = 0;
  for (let i = 0; i <= PROBE_STEPS; i++) {
    const point = await editor.screenOfPoint(x, box.maxY - SHOULDER_DEPTH - (i * STUD) / 4, z);
    await page.mouse.move(point.sx, point.sy);
    await page.waitForTimeout(700);
    await page.mouse.move(point.sx + 1, point.sy);
    await page.mouse.move(point.sx, point.sy);
    const hover = await editor.hoverIn("assist");
    const joints = hover.placement?.joints ?? 0;
    if (joints > 0) {
      expect(hover.placement?.accepted).toBe(false);
      await expect(page.locator(".placement-chip")).toContainText(/Overlaps my-standing-torso/u);
      refusedSeats++;
    }
  }
  expect(refusedSeats).toBeGreaterThan(0);
  expect((await editor.footprints()).length).toBe(2);
});

test("a user's own arm held a quarter turn round seats with that roll kept", async ({ page }) => {
  const plain = await seatArm(page, ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"], "maxX", 0);
  await plain.editor.escape();
  await plain.editor.undo();
  await expect.poll(async () => (await plain.editor.footprints()).length).toBe(2);
  await plain.editor.choose(plain.source);
  await page.keyboard.press("r");
  const x = plain.torso.maxX - SIDE_INSET;
  const z = (plain.torso.minZ + plain.torso.maxZ) / 2;
  let rolled: { minZ: number; maxZ: number; minY: number; maxY: number } | undefined;
  for (let i = 0; i <= PROBE_STEPS && rolled === undefined; i++) {
    const point = await plain.editor.screenOfPoint(
      x,
      plain.torso.maxY - SHOULDER_DEPTH - (i * STUD) / 4,
      z,
    );
    await page.mouse.move(point.sx, point.sy);
    const seated = await expect
      .poll(
        async () => {
          await page.mouse.move(point.sx + 1, point.sy);
          await page.mouse.move(point.sx, point.sy);
          const hover = await plain.editor.hoverIn("assist");
          return hover.placement?.accepted === true && hover.placement.joints > 0;
        },
        { timeout: 8_000 },
      )
      .toBe(true)
      .then(
        () => true,
        () => false,
      );
    if (!seated) continue;
    await page.mouse.click(point.sx, point.sy);
    await expect.poll(async () => (await plain.editor.footprints()).length).toBe(3);
    rolled = (await plain.editor.footprints()).find(
      (f) => f.ref !== BASEPLATE && f.box.maxX > plain.torso.maxX,
    )?.box;
  }
  if (rolled === undefined) throw new Error("the rolled arm never seated on the torso's shoulder");
  expect(rolled.minZ).toBeLessThan(plain.arm.minZ - STUD / 8);
  expect(rolled.maxY).toBeGreaterThan(plain.arm.maxY);
});

test("a user's own arm that also carries a studded plate seats on the slanted shoulder", async ({
  page,
}) => {
  const { torso, arm } = await seatArm(
    page,
    ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat", "1 2 -10 8 -30 1 0 0 0 1 0 0 0 1 3024.dat"],
    "maxX",
  );
  expect(arm.maxX).toBeGreaterThan(torso.maxX);
  expect(arm.minY).toBeGreaterThan(torso.minY);
});

test("a user's own arm is refused beside a brick on the builder's own torso shoulder", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  const torsoFile = test.info().outputPath("my-standing-torso.ldr");
  const armFile = test.info().outputPath("my-arm.ldr");
  await writeFile(
    torsoFile,
    usersFile("my-standing-torso.ldr", [...FIGURE, "1 1 30 -68 0 1 0 0 0 1 0 0 0 1 3005.dat"]),
  );
  await writeFile(armFile, usersFile("my-arm.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"]));
  await editor.placeAt(BASEPLATE, FIGURE_AT);
  await editor.escape();
  const torso = await editor.importModel(torsoFile);
  expect(torso.status, torso.text).toBe("placeable");
  await editor.placeAt(torso.item, FIGURE_AT);
  await editor.escape();
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoomAt(FIGURE_AT, ZOOM_IN_STEP);
  const placed = (await editor.footprints()).find((f) => f.ref === torso.item);
  if (!placed) throw new Error("the torso was not placed");
  const { box } = placed;
  const arm = await editor.importModel(armFile);
  expect(arm.status, arm.text).toBe("placeable");
  await editor.choose(arm.item);
  const x = box.maxX - SIDE_INSET;
  const z = (box.minZ + box.maxZ) / 2;
  let refusedSeats = 0;
  for (let i = 0; i <= PROBE_STEPS; i++) {
    const point = await editor.screenOfPoint(x, box.maxY - SHOULDER_DEPTH - (i * STUD) / 4, z);
    await page.mouse.move(point.sx, point.sy);
    await page.waitForTimeout(700);
    await page.mouse.move(point.sx + 1, point.sy);
    await page.mouse.move(point.sx, point.sy);
    const hover = await editor.hoverIn("assist");
    const joints = hover.placement?.joints ?? 0;
    if (joints > 0) {
      expect(hover.placement?.accepted).toBe(false);
      await expect(page.locator(".placement-chip")).toContainText(
        /Overlaps (the Brick 1 × 1 of )?my-standing-torso/u,
      );
      refusedSeats++;
    }
  }
  expect(refusedSeats).toBeGreaterThan(0);
  expect((await editor.footprints()).length).toBe(2);
});

test("a user's own arm is refused where the head of the builder's own minifig touches the shoulder collar", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  const torsoFile = test.info().outputPath("my-minifig.ldr");
  const armFile = test.info().outputPath("my-arm.ldr");
  await writeFile(
    torsoFile,
    usersFile("my-minifig.ldr", [...FIGURE, "1 14 0 -72 0 1 0 0 0 1 0 0 0 1 3626b.dat"]),
  );
  await writeFile(armFile, usersFile("my-arm.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"]));
  await editor.placeAt(BASEPLATE, FIGURE_AT);
  await editor.escape();
  const torso = await editor.importModel(torsoFile);
  expect(torso.status, torso.text).toBe("placeable");
  await editor.placeAt(torso.item, FIGURE_AT);
  await editor.escape();
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoomAt(FIGURE_AT, ZOOM_IN_STEP);
  const placed = (await editor.footprints()).find((f) => f.ref === torso.item);
  if (!placed) throw new Error("the torso was not placed");
  const { box } = placed;
  const arm = await editor.importModel(armFile);
  expect(arm.status, arm.text).toBe("placeable");
  await editor.choose(arm.item);
  const x = box.maxX - SIDE_INSET;
  const z = (box.minZ + box.maxZ) / 2;
  let refusedSeats = 0;
  for (let i = 0; i <= PROBE_STEPS; i++) {
    const point = await editor.screenOfPoint(x, box.maxY - SHOULDER_DEPTH - (i * STUD) / 4, z);
    await page.mouse.move(point.sx, point.sy);
    await page.waitForTimeout(700);
    await page.mouse.move(point.sx + 1, point.sy);
    await page.mouse.move(point.sx, point.sy);
    const hover = await editor.hoverIn("assist");
    const joints = hover.placement?.joints ?? 0;
    if (joints > 0) {
      expect(hover.placement?.accepted).toBe(false);
      await expect(page.locator(".placement-chip")).toContainText(
        /Overlaps (the Minifig Head with Blocked Hollow Stud of )?my-minifig/u,
      );
      refusedSeats++;
    }
  }
  expect(refusedSeats).toBeGreaterThan(0);
  expect((await editor.footprints()).length).toBe(2);
});

const INSIDE_ARMS = [
  { name: "deep inside the torso", line: "1 4 -16 0 0 1 0 0 0 1 0 0 0 1 3819.dat" },
  { name: "slightly inside the torso", line: "1 4 -8 12 0 1 0 0 0 1 0 0 0 1 3819.dat" },
  { name: "behind the torso", line: "1 4 -6 10 14 1 0 0 0 1 0 0 0 1 3819.dat" },
];

for (const inside of INSIDE_ARMS) {
  test(`a user's own arm assembly with a second arm ${inside.name} is not seated on the shoulder`, async ({
    page,
  }) => {
    const editor = await EditorPage.open(page);
    await editor.serveLdrawLibrary();
    await editor.zoom(OVERVIEW_ZOOM);
    await tiltTowardTopDown(page);
    const torsoFile = test.info().outputPath("my-standing-torso.ldr");
    const armFile = test.info().outputPath("my-arm-pair.ldr");
    await writeFile(torsoFile, usersFile("my-standing-torso.ldr", FIGURE));
    await writeFile(
      armFile,
      usersFile("my-arm-pair.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat", inside.line]),
    );
    await editor.placeAt(BASEPLATE, FIGURE_AT);
    await editor.escape();
    const torso = await editor.importModel(torsoFile);
    expect(torso.status, torso.text).toBe("placeable");
    await editor.placeAt(torso.item, FIGURE_AT);
    await editor.escape();
    for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoomAt(FIGURE_AT, ZOOM_IN_STEP);
    const placed = (await editor.footprints()).find((f) => f.ref === torso.item);
    if (!placed) throw new Error("the torso was not placed");
    const { box } = placed;
    const arm = await editor.importModel(armFile);
    expect(arm.status, arm.text).toBe("placeable");
    await editor.choose(arm.item);
    const x = box.maxX - SIDE_INSET;
    const z = (box.minZ + box.maxZ) / 2;
    let refusedSeats = 0;
    for (let i = 0; i <= PROBE_STEPS; i++) {
      const point = await editor.screenOfPoint(x, box.maxY - SHOULDER_DEPTH - (i * STUD) / 4, z);
      await page.mouse.move(point.sx, point.sy);
      await page.waitForTimeout(700);
      await page.mouse.move(point.sx + 1, point.sy);
      await page.mouse.move(point.sx, point.sy);
      const hover = await editor.hoverIn("assist");
      const joints = hover.placement?.joints ?? 0;
      if (joints > 0) {
        expect(hover.placement?.accepted).toBe(false);
        await expect(page.locator(".placement-chip")).toContainText(
          /Overlaps (the Minifig Hips \(Obsolete\) of )?my-standing-torso/u,
        );
        refusedSeats++;
      }
    }
    expect(refusedSeats).toBeGreaterThan(0);
    expect((await editor.footprints()).length).toBe(2);
  });
}

interface DelayedTorsoCopy {
  enabled: boolean;
  release: Array<() => void>;
}

test("a click places a user's own imported torso upright where it was clicked after the tipped copy finishes building", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const delayed: DelayedTorsoCopy = { enabled: false, release: [] };
    Object.assign(window, { delayedTorsoCopy: delayed });
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener(
          "message",
          (event: MessageEvent) => {
            const data: unknown = event.data;
            if (
              !delayed.enabled ||
              typeof data !== "object" ||
              data === null ||
              !("body" in data)
            ) {
              return;
            }
            const body = data.body;
            if (
              typeof body !== "object" ||
              body === null ||
              !("kind" in body) ||
              body.kind !== "imported" ||
              !("model" in body)
            ) {
              return;
            }
            const model = body.model as { report?: { fileName?: string } };
            if (model.report?.fileName !== "my-standing-torso (tipped) at 0 1 0.ldr") return;
            event.stopImmediatePropagation();
            delayed.release.push(() => {
              this.dispatchEvent(new MessageEvent("message", { data }));
            });
          },
          true,
        );
      }
    };
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  const file = test.info().outputPath("my-standing-torso.ldr");
  await writeFile(file, usersFile("my-standing-torso.ldr", FIGURE));
  await editor.placeAt(BASEPLATE, FIGURE_AT);
  await editor.escape();
  await page.evaluate(() => {
    (window as unknown as { delayedTorsoCopy: DelayedTorsoCopy }).delayedTorsoCopy.enabled = true;
  });
  const torso = await editor.importModel(file);
  expect(torso.status, torso.text).toBe("placeable");
  const point = await editor.aim(torso.item, FIGURE_AT);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { delayedTorsoCopy: DelayedTorsoCopy }).delayedTorsoCopy.release
            .length,
      ),
    )
    .toBe(1);
  await page.mouse.click(point.sx, point.sy);
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-queued", "1");
  await page.mouse.move(point.sx + 120, point.sy + 60);
  await page.evaluate(() => {
    const delayed = (window as unknown as { delayedTorsoCopy: DelayedTorsoCopy }).delayedTorsoCopy;
    delayed.enabled = false;
    for (const release of delayed.release.splice(0)) release();
  });
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-queued", "0");
  await expect
    .poll(async () => (await editor.footprints()).map((f) => f.ref))
    .toEqual([BASEPLATE, torso.item]);
  const placed = (await editor.footprints()).find((f) => f.ref === torso.item);
  expect(placed?.box).toEqual({ minX: -19.5, minY: 0, minZ: -1, maxX: 19.5, maxY: 84, maxZ: 20 });
  await editor.escape();
  await editor.undo();
  await expect.poll(async () => (await editor.footprints()).map((f) => f.ref)).toEqual([BASEPLATE]);
});
