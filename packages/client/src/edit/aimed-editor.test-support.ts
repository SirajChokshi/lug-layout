import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { KernelSearchWorld } from "@brr/domain";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { layoutConfig, sessionOf } from "../layout/layout-module.test-support.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import type { IOutcomes } from "../outcomes/outcome-channel.ts";
import { EDITOR, MODEL_IMPORTER, OUTCOMES } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import type { IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

export type { AimedBackend };

const USERS_LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";
export const BASEPLATE_LDU = 640;
export const SPACING_Z_LDU = 1400;
const SPACING_X_LDU = 2800;
const COLUMNS = 3;
const BASEPLATES_ACROSS = 4;
const BASEPLATES_DEEP = 2;
const BASE_CENTRE_X_LDU = 960;
const BASE_CENTRE_Z_LDU = 320;

export async function startAimedEditor(
  rebind: (container: Container) => void = () => undefined,
): Promise<{
  container: Container;
  editor: IEditor;
  backend: AimedBackend;
  solver: KernelSearchWorld["solver"];
  outcomes: IOutcomes;
}> {
  const backend = new AimedBackend();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  rebind(container);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  return {
    container,
    editor,
    backend,
    solver: sessionOf(container).search.solver,
    outcomes: container.get(OUTCOMES),
  };
}

export async function importUsersBricks(
  editor: IEditor,
  name: string,
  bricks: ReadonlyArray<string>,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    [`0 ${name}, a user's own model`, `0 Name: ${name}`, USERS_LICENSE, ...bricks, ""].join("\n"),
  );
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

export async function placeAt(
  editor: IEditor,
  backend: Pick<AimedBackend, "aim">,
  item: string,
  x: number,
  z: number,
): Promise<void> {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

export function displayBase(k: number): ReadonlyArray<string> {
  const lines: string[] = [];
  for (let i = 0; i < BASEPLATES_ACROSS; i++) {
    for (let j = 0; j < BASEPLATES_DEEP; j++) {
      lines.push(
        `1 ${k + 1} ${i * BASEPLATE_LDU} 0 ${j * BASEPLATE_LDU} 1 0 0 0 1 0 0 0 1 3811.dat`,
      );
    }
  }
  return lines;
}

export function siteOf(k: number): { readonly x: number; readonly z: number } {
  return {
    x: ((k % COLUMNS) - 1) * SPACING_X_LDU,
    z: (Math.floor(k / COLUMNS) - 1) * SPACING_Z_LDU,
  };
}

export function centreOf(k: number): { readonly x: number; readonly z: number } {
  const site = siteOf(k);
  return { x: site.x + BASE_CENTRE_X_LDU, z: site.z + BASE_CENTRE_Z_LDU };
}
