import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { toolHints } from "../commands/tool-hints.ts";
import { BASE_LAYER_ID } from "@brr/schema/world";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { layoutConfig } from "../layout/layout-module.test-support.ts";
import { EDITOR, LAYER_SERVICE, MODEL_IMPORTER, OUTCOMES, PLACEMENT_SEARCH } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NO_LOOK,
} from "./headless-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";

const BASEPLATE = "ldraw:3811@2";
const TRACK_ITEM_ID = trackToolId("ldraw:74746");
const STUD = 20;
const TIMEOUT_MS = 180_000;
const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
const FUEL_PUMP = new URL("../../../import/test-data/my-fuel-pump.ldr", import.meta.url);
const WAGONS_FILE = "my-container-and-tank-wagons.ldr";

type Ground = readonly [x: number, z: number];

afterEach(() => {
  vi.unstubAllGlobals();
});

async function builder(outsidePart?: string) {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(
      new InThreadModelImporter(loader, servedConnectors(loader)).declaringOutsideParts(
        outsidePart ? [{ file: WAGONS_FILE, part: outsidePart }] : [],
      ),
    );
  const editor = container.get(EDITOR);
  await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });

  const names = new Map<string, string>();
  const imported = async (name: string, bytes: Uint8Array) => {
    expect(await editor.importModelFile({ name, bytes })).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${name} didn't import`);
    names.set(item, name);
    return item;
  };
  const place = async (item: string, [x, z]: Ground) => {
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    editor.chooseItem(null);
  };
  const select = ([x, z]: Ground) => {
    editor.chooseItem(null);
    backend.aim(x, z);
    editor.click(0, 0, 0);
    return selected();
  };
  const selected = () => (editor.snapshot().selection?.members ?? []).map((member) => member.item);
  const drag = (from: Ground, to: Ground, additive = false) => {
    backend.aim(...from);
    editor.selectDragStart(0, 0, additive);
    backend.aim(...to);
    editor.selectDragMove(0, 0);
    const { gesture } = editor.snapshot();
    const { title, hints } = toolHints(editor.snapshot());
    editor.selectDragEnd(0, 0, 0);
    return { gesture, title, hints };
  };
  const toggle = (at: Ground) => {
    backend.aim(...at);
    editor.toggleSelected(0, 0);
  };
  const lay = (from: Ground, to: Ground) => {
    editor.chooseItem(TRACK_ITEM_ID);
    backend.aim(...from);
    editor.dragStart(0, 0);
    for (let step = 1; step <= 8; step++) {
      backend.aim(
        from[0] + ((to[0] - from[0]) * step) / 8,
        from[1] + ((to[1] - from[1]) * step) / 8,
      );
      editor.dragMove(0, 0);
    }
    editor.dragEnd(0, 0, 0);
    editor.dropTrackEnd();
    editor.chooseItem(null);
  };
  const named = (item: string) => names.get(item) ?? item;
  const standing = () => {
    const { refs, placements } = editor.dump();
    return placements.refId
      .map(
        (ref, i) =>
          `${named(refs[ref] ?? "")} ${placements.x[i]},${placements.z[i]} y${placements.yPlates[i]}`,
      )
      .toSorted();
  };
  const track = () =>
    editor
      .dump()
      .laidTrack.map((piece) => JSON.stringify(piece))
      .toSorted();
  const refusal = () => editor.snapshot().selectionRefusal;
  const said = () => container.get(OUTCOMES).latest()?.text ?? null;
  const shown = () => container.get(OUTCOMES).shown();
  const layers = container.get(LAYER_SERVICE);
  return {
    editor,
    backend,
    imported,
    place,
    select,
    selected,
    toggle,
    drag,
    lay,
    standing,
    track,
    refusal,
    said,
    shown,
    layers,
    search: container.get(PLACEMENT_SEARCH),
  };
}

const PUMP = "my-fuel-pump.ldr";
const PLATE_CORNER: Ground = [-200, -200];

async function stackOnABaseplate() {
  const scene = await builder();
  const pump = await scene.imported(PUMP, await readFile(FUEL_PUMP));
  await scene.place(BASEPLATE, [0, 0]);
  await scene.place(pump, [100, 100]);
  await scene.place(pump, [100, 100]);
  return { ...scene, pump, built: scene.standing() };
}

it(
  "refuses a track stroke on a locked layer while it is being drawn, naming the layer and what unlocks it, and lays nothing",
  async () => {
    const { editor, backend, place, track, said, layers } = await builder();
    await place(BASEPLATE, [0, 0]);
    layers.setLocked(BASE_LAYER_ID, true);
    editor.chooseItem(TRACK_ITEM_ID);
    backend.aim(-300, 500);
    editor.dragStart(0, 0);
    backend.aim(300, 500);
    editor.dragMove(0, 0);
    const midStroke = { said: said(), hint: toolHints(editor.snapshot()).title };
    editor.dragEnd(0, 0, 0);

    expect(midStroke.said).toEqual({
      tone: "refused",
      headline: "Can't lay track",
      detail: `layer "Parts" is locked, so nothing can be added to it (15 studs right and 25 studs forward from the layout's starting point) · click its lock in Layers to unlock it`,
    });
    expect(midStroke.hint).not.toContain("Laying");
    expect(track()).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "says why a baseplate can't stand on another and what to do, without repeating the held name, and drops that once a user's own model is picked",
  async () => {
    const { editor, backend, imported, place, said, shown } = await builder();
    const pump = await imported(PUMP, await readFile(FUEL_PUMP));
    await place(BASEPLATE, [0, 0]);
    await chosen(editor, BASEPLATE);
    backend.aim(STUD, 0);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    const refused = { said: said(), shown: shown().length };
    await chosen(editor, pump);

    expect(refused.said).toEqual({
      tone: "refused",
      headline: "Can't place",
      detail:
        "overlaps another 3811 Baseplate 32 × 32, Green (14.5 studs left and 15.5 studs back from the layout's starting point) · move or delete it first",
    });
    expect(refused.shown).toBeGreaterThan(0);
    expect(shown()).toEqual([]);
  },
  TIMEOUT_MS,
);

it(
  "counts a user's model and a baseplate as pieces, and says the click is refused while their copy can't be pasted",
  async () => {
    const { editor, backend, toggle, select, said } = await stackOnABaseplate();
    select(PLATE_CORNER);
    toggle([100, 100]);
    editor.copySelection();
    const copied = said()?.headline;
    backend.aim(...PLATE_CORNER);
    editor.pasteClipboard();
    editor.pointerMove(0, 0);
    const { title, hints } = toolHints(editor.snapshot());
    editor.click(0, 0, 0);

    expect(copied).toBe("Copied 2 pieces");
    expect(title).toBe("Pasting 2 pieces");
    expect(JSON.stringify(hints)).toContain("refused here");
    expect(said()).toMatchObject({ tone: "refused", headline: "Can't paste" });
  },
  TIMEOUT_MS,
);
