import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { LayoutKernel } from "@brr/domain";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { expect, vi } from "vitest";
import type { IPartSolids } from "../catalog/part-solids.ts";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import type { Placeable } from "../edit/placeable.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { layoutKernelOf } from "../layout/layout-module.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { PosedPlaceable, type ClashOut, type PartClash } from "./part-clash.ts";
import {
  layoutConfig,
} from "../layout/layout-module.test-support.ts";

const SIDING = "my-gantry-siding.ldr";
const STRAIGHT = "ldraw:74746";
export const SIDING_AT_JOINT_X = 160;
const RUN_FIRST_STRAIGHT_X = 480;
export const TURNED_ABOUT = 2;
const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

function sidingFile(plate: string): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${SIDING}, a user's own model`,
      `0 Name: ${SIDING}`,
      "0 Author: lug-layout test",
      `0 !LICENSE ${CC_BY_4}`,
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      plate,
      "1 4 -190 -24 50 1 0 0 0 1 0 0 0 1 3004.dat",
      "",
    ].join("\n"),
  );
}

export interface ImportedSiding {
  readonly placeable: Placeable;
  readonly solids: IPartSolids;
  readonly laidSkip: ReadonlySet<number>;
  readonly heldSkip: ReadonlySet<number>;
}

export async function importedSiding(plate: string): Promise<ImportedSiding> {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  expect(await editor.importModelFile({ name: SIDING, bytes: sidingFile(plate) })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  const catalog = container.get(PLACEABLE_CATALOG);
  const placeable = catalog.placeables().find((candidate) => candidate?.id === item);
  if (!placeable) throw new Error(`${SIDING} didn't import`);
  const { partIndex, count } = placeable.partTransforms;
  await catalog.loadPartSolids(new Set(Array.from(partIndex)));
  const parts = catalog.parts();
  const straight = Array.from(partIndex).findIndex((part) => parts[part]?.id === STRAIGHT);
  if (straight < 0) throw new Error(`${SIDING} has no ${STRAIGHT}`);
  const others = Array.from({ length: count }, (_, at) => at).filter((at) => at !== straight);
  return {
    placeable,
    solids: catalog.partSolids(),
    laidSkip: new Set(others),
    heldSkip: new Set([straight]),
  };
}

export async function layoutKernel(): Promise<LayoutKernel> {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

export class SidingAtRun {
  private readonly laid = new PosedPlaceable();
  private readonly held = new PosedPlaceable();

  constructor(private readonly siding: ImportedSiding) {}

  judge(clash: PartClash, heldX: number, heldZ: number, rot: number, out: ClashOut): void {
    const { placeable, solids, laidSkip, heldSkip } = this.siding;
    this.laid.place(placeable, RUN_FIRST_STRAIGHT_X, 0, 0, 0, solids);
    this.held.place(placeable, heldX, heldZ, 0, rot, solids);
    clash.first(this.laid, laidSkip, this.held, heldSkip, out);
  }
}
