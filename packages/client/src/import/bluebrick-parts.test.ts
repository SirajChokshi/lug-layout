import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { BlueBrickOutcome, BlueBrickPartPlacement, BlueBrickPlan } from "@brr/import";
import { STUD_LDU } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { contentSha256 } from "@brr/storage";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { posedBox } from "../edit/placed-chunks.ts";
import type { Placeable } from "../edit/placeable.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { InThreadModelImporter } from "./in-thread-importer.test-support.ts";

const blueBrickFixtures = new URL("../../../test-fixtures/bluebrick/", import.meta.url);
const HALF_STUD_LDU = STUD_LDU / 2;
const IMPORT_TIMEOUT_MS = 120_000;
const IDENTITY_AT_ORIGIN = "0 0 0 1 0 0 0 1 0 0 0 1";

async function importingCatalog() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  bindTestLayoutLoader(container);
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const importer = new InThreadModelImporter(container.get(PART_BUNDLE_LOADER));
  container.rebind(MODEL_IMPORTER).toConstantValue(importer);
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(await container.get(PART_BUNDLE_LOADER).loadIndex("standard"));
  return { catalog, importer };
}

async function loaded(catalog: IPlaceableCatalog, itemId: string): Promise<Placeable> {
  const refId = catalog.itemRefId(itemId);
  if (refId === null) throw new Error(`${itemId} isn't in the catalog`);
  return catalog.load(refId);
}

async function placeableOf(
  catalog: IPlaceableCatalog,
  outcome: BlueBrickOutcome,
  number: number,
): Promise<{ readonly kind: string; readonly placeable: Placeable }> {
  if (outcome.kind === "model") {
    return { kind: "OMR set", placeable: await loaded(catalog, `omr:${outcome.model}`) };
  }
  if (outcome.kind !== "part") throw new Error(`a ${outcome.kind} brick isn't placed`);
  const palette = catalog.resolveRef(`ldraw:${outcome.part}`, outcome.color);
  if (palette) return { kind: "palette part", placeable: await catalog.load(palette.refId) };
  const bytes = new TextEncoder().encode(
    `1 ${outcome.color} ${IDENTITY_AT_ORIGIN} ${outcome.part}.dat\n`,
  );
  const imported = await catalog.addImported({
    name: `${outcome.part} in ${outcome.color}.ldr`,
    bytes,
    sha256: await contentSha256(bytes),
    number,
  });
  if (imported.kind !== "placeable") throw new Error(`${outcome.part} wasn't imported`);
  return { kind: "library part", placeable: await loaded(catalog, imported.item.id) };
}

function framedPlan({ cells }: Placeable): BlueBrickPlan {
  return [
    cells.cellX0 * STUD_LDU,
    cells.cellZ0 * STUD_LDU,
    (cells.cellX0 + cells.width) * STUD_LDU,
    (cells.cellZ0 + cells.depth) * STUD_LDU,
  ];
}

function worldPlan(plan: BlueBrickPlan, { x, z, rot }: BlueBrickPartPlacement): readonly number[] {
  const [minX, minZ, maxX, maxZ] = plan;
  const box = posedBox({ min: [minX, 0, minZ], max: [maxX, 0, maxZ] }, x, z, 0, rot);
  return [box.minX, box.minZ, box.maxX, box.maxZ];
}

function worldStuds(placeable: Placeable, { x, z, rot }: BlueBrickPartPlacement): string[] {
  const { onLattice, cellX, cellZ } = placeable.studLattice;
  const studs: string[] = [];
  for (let i = 0; i < onLattice.length; i++) {
    if (!onLattice[i]) continue;
    const localX = (cellX[i] ?? 0) * STUD_LDU + HALF_STUD_LDU;
    const localZ = (cellZ[i] ?? 0) * STUD_LDU + HALF_STUD_LDU;
    const at = posedBox({ min: [localX, 0, localZ], max: [localX, 0, localZ] }, x, z, 0, rot);
    studs.push(`${at.minX},${at.minZ}`);
  }
  return studs;
}

function onTheStudLattice(stud: string): boolean {
  return stud
    .split(",")
    .map(Number)
    .every((ldu) => (((ldu - HALF_STUD_LDU) % STUD_LDU) + STUD_LDU) % STUD_LDU === 0);
}

it(
  "places a BlueBrick map's palette parts, OMR set and library parts stud for stud with each other on the world's stud lattice",
  async () => {
    const { catalog, importer } = await importingCatalog();
    const bytes = await readFile(new URL("club-town.bbm", blueBrickFixtures));
    const layout = await importer.blueBrickLayout(bytes);
    const resolved = await Promise.all(
      layout.parts.map(async ({ brick, entry }, number) => {
        const outcome = layout.mapping[entry]?.outcome;
        if (!outcome) throw new Error(`mapping entry ${entry} is missing`);
        return { brick, ...(await placeableOf(catalog, outcome, number + 1)) };
      }),
    );
    const { placements, issues } = await importer.blueBrickParts(
      bytes,
      resolved.map(({ brick, placeable }) => ({ brick, plan: framedPlan(placeable) })),
    );
    const placed = placements.map((placement) => {
      const part = resolved.find(
        ({ brick }) =>
          brick.layer === placement.brick.layer && brick.brick === placement.brick.brick,
      );
      if (!part) throw new Error(`brick ${placement.brick.brick} wasn't asked for`);
      return {
        kind: part.kind,
        layer: placement.brick.layer,
        plan: worldPlan(framedPlan(part.placeable), placement),
        studs: worldStuds(part.placeable, placement),
      };
    });
    const firstBaseplateStuds = new Set(placed[0]?.studs);

    expect(issues).toEqual([
      { kind: "notQuarterTurn", brick: { layer: 1, brick: 3 }, orientation: "45" },
    ]);
    expect(placed.map(({ kind, layer, plan }) => [kind, layer, plan])).toEqual([
      ["palette part", 0, [0, 0, 640, 640]],
      ["palette part", 0, [640, 0, 1280, 640]],
      ["palette part", 0, [0, 640, 640, 1280]],
      ["palette part", 0, [640, 640, 1280, 1280]],
      ["OMR set", 1, [1280, 0, 2280, 640]],
      ["library part", 1, [80, 120, 160, 160]],
      ["library part", 1, [200, 160, 240, 240]],
    ]);
    expect(placed.filter(({ studs }) => studs.length === 0)).toEqual([]);
    expect(
      placed.flatMap(({ kind, studs }) =>
        studs.filter((stud) => !onTheStudLattice(stud)).map((stud) => `${kind} ${stud}`),
      ),
    ).toEqual([]);
    for (const { studs } of placed.filter(({ kind }) => kind === "library part")) {
      expect(studs.filter((stud) => !firstBaseplateStuds.has(stud))).toEqual([]);
    }
  },
  IMPORT_TIMEOUT_MS,
);
