import { readFileSync } from "node:fs";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { AXIS_NEG_Y, GENDER_FEMALE, type ConnectorTable } from "@brr/domain";
import type { PierCourse } from "@brr/schema/bundle";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  InThreadModelImporter,
  RetiringWorkerPool,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import {
  CONNECTOR_TABLES,
  EDITOR,
  IMPORT_WORKER_POOL,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  TRACK_PIERS,
} from "../tokens.ts";
import { NO_LOOK } from "./aimed-backend.test-support.ts";
import { startBundleEditor } from "./bundle-editor.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { pierGeometry } from "./pier-sites.ts";
import { PierKitBook } from "./learned-piers.ts";
import { pierFile, type PierKit } from "./pier-kit.ts";
import type { Placeable } from "./placeable.ts";

const HALF_STUD_LDU = STUD_LDU / 2;

function cellsOf(
  course: PierCourse,
  shift: readonly [number, number, number],
): ReadonlyArray<string> {
  const cells: string[] = [];
  const left = course.centreX / SIXTEENTHS_PER_LDU - (course.columns * STUD_LDU) / 2;
  const back = course.centreZ / SIXTEENTHS_PER_LDU - (course.rows * STUD_LDU) / 2;
  for (let column = 0; column < course.columns; column++) {
    for (let row = 0; row < course.rows; row++) {
      const x = (left + HALF_STUD_LDU + column * STUD_LDU + shift[0] - HALF_STUD_LDU) / STUD_LDU;
      const z = (back + HALF_STUD_LDU + row * STUD_LDU + shift[2] - HALF_STUD_LDU) / STUD_LDU;
      cells.push(`${x},${z}`);
    }
  }
  return cells.toSorted();
}

function topStudCells(pier: Placeable): ReadonlyArray<string> {
  const studs = pierGeometry(pier)?.topStuds ?? new Int32Array(0);
  const cells: string[] = [];
  for (let s = 0; s < studs.length; s += 2) cells.push(`${studs[s]},${studs[s + 1]}`);
  return cells.toSorted();
}

const ORIGIN_INTS = 3;
const TRANSLATION_X = 3;
const TRANSLATION_Y = 7;
const TRANSLATION_Z = 11;

function clutchCells(pier: Placeable, table: ConnectorTable): ReadonlyArray<string> {
  const m = pier.partTransforms.matrices;
  let bottom = Number.POSITIVE_INFINITY;
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] !== GENDER_FEMALE || table.axis[c] !== AXIS_NEG_Y) continue;
    bottom = Math.min(bottom, table.origin[c * ORIGIN_INTS + 1] ?? 0);
  }
  const found = new Set<string>();
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] !== GENDER_FEMALE || table.axis[c] !== AXIS_NEG_Y) continue;
    if (table.origin[c * ORIGIN_INTS + 1] !== bottom) continue;
    const x = (table.origin[c * ORIGIN_INTS] ?? 0) / SIXTEENTHS_PER_LDU + (m[TRANSLATION_X] ?? 0);
    const z =
      (table.origin[c * ORIGIN_INTS + 2] ?? 0) / SIXTEENTHS_PER_LDU + (m[TRANSLATION_Z] ?? 0);
    const cellX = (x - HALF_STUD_LDU) / STUD_LDU;
    const cellZ = (z - HALF_STUD_LDU) / STUD_LDU;
    if (Number.isInteger(cellX) && Number.isInteger(cellZ)) found.add(`${cellX},${cellZ}`);
  }
  return [...found].toSorted();
}

function undersideLdu(pier: Placeable, table: ConnectorTable): number {
  let bottom = Number.POSITIVE_INFINITY;
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] === GENDER_FEMALE && table.axis[c] === AXIS_NEG_Y) {
      bottom = Math.min(bottom, table.origin[c * ORIGIN_INTS + 1] ?? 0);
    }
  }
  return bottom / SIXTEENTHS_PER_LDU + (pier.partTransforms.matrices[TRANSLATION_Y] ?? 0);
}

function userFile(part: string): { readonly name: string; readonly bytes: Uint8Array } {
  const name = `my-${part}-course.ldr`;
  const text = `0 My ${part} course\n0 Name: ${name}\n0 Author: A Builder\n1 15 0 0 0 1 0 0 0 1 0 0 0 1 ${part}.dat\n`;
  return { name, bytes: new TextEncoder().encode(text) };
}

it("reads the same pier geometry from a user's own one-part file of every kit course as the bundle's course facts state: studs on every cell of its stud grid at its top, an anti-stud on the stud lattice under every one to clutch what it stands on, and that underside resting on the table", async () => {
  const { container, editor } = await startBundleEditor({ connectors: true });
  const catalog = container.get(PLACEABLE_CATALOG);
  const connectorTables = container.get(CONNECTOR_TABLES);
  const { pierCourses } = await container.get(PART_BUNDLE_LOADER).loadManifest("standard");

  const differing: string[] = [];
  for (const course of pierCourses.courses) {
    const part = course.part.replace(/^ldraw:/u, "");
    expect(await editor.importModelFile(userFile(part))).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    const pier = catalog.placeables().find((candidate) => candidate?.id === item);
    if (!pier) throw new Error(`my ${part} course isn't in the catalog`);
    const { tables } = await connectorTables.load(pier);
    const table = tables[pier.partTransforms.partIndex[0] ?? 0];
    if (!table) throw new Error(`my ${part} course has no connector table`);
    const grid = cellsOf(course, pier.frameShift);
    const read = {
      top: topStudCells(pier),
      topLdu: pierGeometry(pier)?.topLdu,
      clutch: clutchCells(pier, table),
      restLdu: undersideLdu(pier, table),
    };
    const stated = {
      top: grid,
      topLdu: course.topSixteenths / SIXTEENTHS_PER_LDU + pier.frameShift[1],
      clutch: grid,
      restLdu: 0,
    };
    if (JSON.stringify(read) !== JSON.stringify(stated)) {
      differing.push(
        `${course.part}: read ${JSON.stringify(read)}, stated ${JSON.stringify(stated)}`,
      );
    }
  }

  expect({ compared: pierCourses.courses.length > 0, differing }).toEqual({
    compared: true,
    differing: [],
  });
}, 600_000);

const TALL_BRICKS = new URL("../../../test-fixtures/mils/my-tall-bricks.mpd", import.meta.url);
const PIER_PLATES = 9;
const BRICK_PLATES = 3;
const BRICK_LDU = BRICK_PLATES * PLATE_LDU;
const TALL_BRICK_LDU = PIER_PLATES * PLATE_LDU;
const BOX_FLOATS = 6;
const HELD_BLOCK = Int32Array.from([0, 1, 2, 3].flatMap((x) => [0, 1].flatMap((z) => [x, z])));

async function pierEditor(worker: boolean) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: worker ? "https://bundle.test/" : "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const loader = container.get(PART_BUNDLE_LOADER);
  const pool = new RetiringWorkerPool(loader, servedConnectors(loader));
  if (worker) container.rebind(IMPORT_WORKER_POOL).toConstantValue(pool);
  else
    container
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const catalog = container.get(PLACEABLE_CATALOG);
  const pier = async (plates = PIER_PLATES) => {
    const poses = await container.get(TRACK_PIERS).piersFor({
      pieces: [
        {
          indices: [],
          bottomLdu: plates * PLATE_LDU,
          antiStuds: HELD_BLOCK,
          heldAntiStuds: HELD_BLOCK,
          restPoints: new Float64Array(0),
          trackColor: 72,
          centreX: 0,
          centreZ: 0,
        },
      ],
      fits: () => true,
    });
    return poses.flatMap((pose) => {
      const found = catalog.placeables()[pose.refId];
      return found
        ? [
            {
              label: found.label,
              parts: found.parts.count,
              heights: Array.from(
                { length: found.parts.count },
                (_, part) =>
                  (found.partBoxes[part * BOX_FLOATS + 4] ?? 0) -
                  (found.partBoxes[part * BOX_FLOATS + 1] ?? 0),
              ).toSorted((a, b) => a - b),
            },
          ]
        : [];
    });
  };
  const tall = readFileSync(TALL_BRICKS, "utf8");
  const extendedTall = (part: string, plates: number) => {
    const bricks = Array.from(
      { length: (plates - PIER_PLATES) / BRICK_PLATES },
      (_, below) => `1 16 0 ${TALL_BRICK_LDU + below * BRICK_LDU} 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    );
    return tall
      .replaceAll("my-tall-brick.dat", part)
      .replace(
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\30144s01.dat",
        ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\30144s01.dat", ...bricks].join("\n"),
      );
  };
  const importTall = async (name: string, part: string) => {
    expect(
      await editor.importModelFile({
        name,
        bytes: new TextEncoder().encode(tall.replaceAll("my-tall-brick.dat", part)),
      }),
    ).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  };
  return { container, editor, catalog, pier, tall, extendedTall, importTall, pool };
}

it("builds a raised run's pier from a builder's own tall brick once their model brings it in, one brick where the bundle's courses take three", async () => {
  const { editor, catalog, pier, tall, importTall } = await pierEditor(false);
  const before = await pier();
  await importTall("my-tall-bricks.mpd", "my-tall-brick.dat");
  const importedCourses = catalog.pierCourses().courses.map((course) => course.part);
  const label = `Track pier 2 x 4, ${PIER_PLATES} plates`;
  const summary = (found: Awaited<ReturnType<typeof pier>>) =>
    found.map(({ label: shown, parts }) => ({ label: shown, parts }));
  expect({ before: summary(before), after: summary(await pier()) }).toEqual({
    before: [{ label, parts: 3 }],
    after: [{ label, parts: 1 }],
  });
  expect(catalog.pierCourses().courses.map((course) => course.part)).toEqual(importedCourses);
  expect(
    catalog
      .parts()
      .filter((part) => part.id.startsWith("custom:"))
      .map((part) => part.id),
  ).toEqual(importedCourses.filter((part) => part.startsWith("custom:")));
  const abandoned = editor.importModelFile({
    name: "my-abandoned-brick.mpd",
    bytes: new TextEncoder().encode(tall.replaceAll("my-tall-brick.dat", "my-abandoned-brick.dat")),
  });
  await vi.waitFor(() => expect(editor.cancelImport()).toBe(true));
  await abandoned.catch(() => false);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  await importTall("my-library-named-brick.mpd", "3001.dat");
  const mixed = await pier(PIER_PLATES + BRICK_PLATES);
  expect(mixed.map(({ heights }) => heights)).toEqual([[BRICK_LDU, TALL_BRICK_LDU]]);
  expect(await pier(2 * PIER_PLATES)).toEqual([
    {
      label: `Track pier 2 x 4, ${2 * PIER_PLATES} plates`,
      parts: 2,
      heights: [TALL_BRICK_LDU, TALL_BRICK_LDU],
    },
  ]);
  const taller = tall
    .replaceAll("my-tall-brick.dat", "my-taller-brick.dat")
    .replace(
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\30144s01.dat",
      `1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\30144s01.dat\n1 16 0 ${TALL_BRICK_LDU} 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    );
  expect(
    await editor.importModelFile({
      name: "my-taller-bricks.mpd",
      bytes: new TextEncoder().encode(taller),
    }),
  ).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const learned = catalog.pierCourses().courses.map((course) => course.part);
  const stacked = 2 * PIER_PLATES + BRICK_PLATES;
  expect(await pier(stacked)).toEqual([
    {
      label: `Track pier 2 x 4, ${stacked} plates`,
      parts: 2,
      heights: [TALL_BRICK_LDU, TALL_BRICK_LDU + BRICK_LDU],
    },
  ]);
  expect(catalog.pierCourses().courses.map((course) => course.part)).toEqual(learned);
}, 120_000);

it("stacks own bricks from separate imports after a cancelled import retires the import worker", async () => {
  const { editor, catalog, pier, tall, extendedTall, importTall, pool } = await pierEditor(true);
  await importTall("my-tall-bricks.mpd", "my-tall-brick.dat");
  pool.held = "my-abandoned-brick.mpd";
  const abandoned = editor.importModelFile({
    name: "my-abandoned-brick.mpd",
    bytes: new TextEncoder().encode(tall.replaceAll("my-tall-brick.dat", "my-abandoned-brick.dat")),
  });
  await vi.waitFor(() => expect(pool.known).toHaveLength(2));
  catalog.cancelImports();
  await abandoned.catch(() => false);
  expect(pool.retired).toBe(1);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  expect(
    await editor.importModelFile({
      name: "my-taller-bricks.mpd",
      bytes: new TextEncoder().encode(
        extendedTall("my-taller-brick.dat", PIER_PLATES + BRICK_PLATES),
      ),
    }),
  ).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const learned = catalog.pierCourses();
  const lower = learned.courses.find((course) => course.part.endsWith("/my-tall-brick.dat"))?.part;
  const upper = learned.courses.find((course) =>
    course.part.endsWith("/my-taller-brick.dat"),
  )?.part;
  expect(pool.known.at(-1)).toContain(lower);
  expect(learned.stacks.has(`${lower}\u0000${upper}`)).toBe(true);
  const stacked = 2 * PIER_PLATES + BRICK_PLATES;
  expect(await pier(stacked)).toEqual([
    {
      label: `Track pier 2 x 4, ${stacked} plates`,
      parts: 2,
      heights: [TALL_BRICK_LDU, TALL_BRICK_LDU + BRICK_LDU],
    },
  ]);
}, 120_000);

it("pairs own bricks that two overlapping imports bring in", async () => {
  const { editor, catalog, pier, extendedTall, pool } = await pierEditor(true);
  const plates = [PIER_PLATES + 2 * BRICK_PLATES, PIER_PLATES + 3 * BRICK_PLATES];
  const files = plates.map((height) => ({
    name: `my-overlap-${height}.mpd`,
    bytes: new TextEncoder().encode(extendedTall(`my-overlap-${height}.dat`, height)),
  }));
  for (const file of files) editor.prepareModelFile(file);
  const imported = await Promise.all(files.map((file) => editor.importModelFile(file)));
  expect(imported).toEqual([true, true]);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const learned = catalog.pierCourses();
  const [lower, upper] = learned.courses.map((course) => course.part);
  expect(learned.courses).toHaveLength(2);
  expect(learned.courses.filter((course) => pool.known[1]?.includes(course.part))).toHaveLength(1);
  expect(learned.stacks.has(`${lower}\u0000${upper}`)).toBe(true);
  const overlapped = 2 * PIER_PLATES + 5 * BRICK_PLATES;
  expect(await pier(overlapped)).toEqual([
    {
      label: `Track pier 2 x 4, ${overlapped} plates`,
      parts: 2,
      heights: [TALL_BRICK_LDU + 2 * BRICK_LDU, TALL_BRICK_LDU + 3 * BRICK_LDU],
    },
  ]);
}, 120_000);

it("writes a pier whose library 3001.dat sits beside the builder's own embedded 3001.dat", async () => {
  const { container, catalog, importTall } = await pierEditor(false);
  await importTall("my-library-named-brick.mpd", "3001.dat");
  const own = catalog.pierCourses().courses.find((course) => course.part.endsWith("/3001.dat"));
  expect(own).toBeDefined();
  if (own === undefined) return;
  const book = new PierKitBook<null>(
    container.get(PART_BUNDLE_LOADER),
    () => catalog.pierCourses(),
    () => null,
    () => undefined,
  );
  await book.ready();
  const course = (part: string, plates: number): PierCourse => ({
    part,
    plates,
    columns: own.columns,
    rows: own.rows,
    centreX: own.centreX,
    centreZ: own.centreZ,
    topSixteenths: own.topSixteenths,
    bottomSixteenths: own.bottomSixteenths,
    producedColors: [72],
  });
  const kit: PierKit = {
    footprint: { narrow: 2, wide: 4 },
    courses: [],
    stacking: new Uint8Array(),
    caps: [],
    capStacking: new Uint8Array(),
  };
  const file = book.file(
    kit,
    [course(own.part, own.plates), course("ldraw:3001", BRICK_PLATES)],
    [72, 72],
    pierFile,
  );
  expect(file).not.toBeNull();
  const sections = new Set(
    (file?.text ?? "")
      .split("\n")
      .filter((line) => line.startsWith("0 FILE "))
      .map((line) => line.slice("0 FILE ".length)),
  );
  const references = (file?.text ?? "")
    .split("\n")
    .filter((line) => line.startsWith("1 "))
    .map((line) => line.split(" ").slice(14).join(" "));
  expect(references).toContain("3001.dat");
  expect(references).toContain(own.reference);
  expect(sections.has("3001.dat")).toBe(false);
  expect(sections.has(own.reference)).toBe(true);
  expect(own.reference).toMatch(/^brr-custom\/[0-9a-f]{12}\/3001\.dat$/u);
}, 120_000);

it("works the pier parts out again after a download they need failed once", async () => {
  const { container, catalog, importTall } = await pierEditor(false);
  await importTall("my-tall-brick.ldr", "tall-brick.dat");
  const loader = container.get(PART_BUNDLE_LOADER);
  const dropped = new TypeError("Failed to fetch");
  const kits = new PierKitBook<number>(
    loader,
    () => catalog.pierCourses(),
    ({ courses }) => courses.length,
    () => undefined,
  );
  const tries: Array<number | string> = [];
  const work = async (): Promise<void> => {
    tries.push(await kits.ready().catch((error: Error) => error.message));
  };

  vi.spyOn(loader, "loadManifest").mockRejectedValueOnce(dropped);
  await work();
  vi.spyOn(loader, "loadCrosswalk").mockRejectedValueOnce(dropped);
  await work();
  await work();

  expect(tries).toEqual(["Failed to fetch", "Failed to fetch", expect.any(Number)]);
  expect(kits.stale()).toBe(false);
}, 120_000);
