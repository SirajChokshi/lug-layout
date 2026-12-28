import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { CONNECTOR_TABLES, LAYOUT_DRIVE, LAYOUT_LINK, PLAN_SERVICE } from "../tokens.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";

const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.unstubAllGlobals();
});

it("finishes a Fill tables that waited for plates while the held plate's placement search was still running", async () => {
  const plates = Promise.withResolvers<void>();
  let held: string | null = null;
  const { editor, backend, container } = await startAimedEditor((bound) => {
    const drive = bound.get(LAYOUT_DRIVE);
    bound.rebind(LAYOUT_DRIVE).toConstantValue({
      until: (deadlineMs, budget) => {
        if (deadlineMs === Number.POSITIVE_INFINITY) drive.until(deadlineMs, budget);
      },
    });
    const tables = bound.get(CONNECTOR_TABLES);
    bound.rebind(CONNECTOR_TABLES).toConstantValue({
      load: (placeable, fresh) =>
        held === null || placeable.id === held
          ? tables.load(placeable, fresh)
          : plates.promise.then(() => tables.load(placeable, fresh)),
      loaded: (placeable) => tables.loaded(placeable),
    });
  });
  disposals.push(() => editor.dispose());
  container.get(PLAN_SERVICE).drawTable({ minX: -160, minZ: 0, maxX: 1140, maxZ: 660 });
  const plate = await importUsersBricks(editor, "my-tan-baseplate.ldr", [
    "1 19 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ]);
  held = plate;
  await placeAt(editor, backend, plate, 160, 320);
  expect(editor.snapshot().placements).toBe(1);
  expect(container.get(LAYOUT_LINK).waiting).toBe(true);

  editor.fillTables(0);
  expect(editor.snapshot().placements).toBe(1);
  plates.resolve();
  await expectWhenNotified(editor, () => expect(editor.snapshot().placements).toBeGreaterThan(1));
  expect(editor.snapshot().lastFill?.item).toBe(plate);
});
