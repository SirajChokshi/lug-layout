import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { BASE_LAYER_ID } from "@brr/schema/world";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { toolHints } from "../commands/tool-hints.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { layoutEngine, loopbackLayout } from "../layout/layout-module.test-support.ts";
import {
  EDITOR,
  EDITOR_CAMERA,
  LAYER_SERVICE,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  MODEL_IMPORTER,
  PLAN_TRACK_HEIGHTS,
} from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NDC_SPAN_LDU,
  NO_LOOK,
} from "./headless-editor.test-support.ts";
import { ANY_SELECTION, type SelectionFilter } from "./selection-filter.ts";
import { trackToolId } from "./track-edit-session.ts";

const BASEPLATE = "ldraw:3811@2";
const TRACK_ITEM_ID = trackToolId("ldraw:74746");
const TIMEOUT_MS = 180_000;
const PLAN_VIEW_SHOWN_MS = 1_000;
const FRAME_MS = 100;
const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;
const PUMP = "my-fuel-pump.ldr";
const FUEL_PUMP = new URL("../../../import/test-data/my-fuel-pump.ldr", import.meta.url);
const TRACK = "track";

type Ground = readonly [x: number, z: number];

const ON_BASEPLATE: Ground = [-200, -200];
const ON_PUMP: Ground = [100, 100];
const ON_TRACK: Ground = [-160, 600];
const ROUND_THE_MODULE: readonly [Ground, Ground] = [
  [-400, -400],
  [400, 400],
];
const ACROSS_THE_BASEPLATE_ALONE: readonly [Ground, Ground] = [
  [-150, -150],
  [-250, -250],
];
const ROUND_EVERYTHING: readonly [Ground, Ground] = [
  [-700, -700],
  [700, 900],
];

afterEach(() => {
  vi.unstubAllGlobals();
});

function ndcOf([x, z]: Ground): Ground {
  return [x / NDC_SPAN_LDU, -z / NDC_SPAN_LDU];
}

async function moduleOnTwoLayers() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
    }),
  );
  const loopback = loopbackLayout();
  container.rebind(LAYOUT_WORKER).toConstantValue(loopback.start);
  container.rebind(LAYOUT_DRIVE).toConstantValue(loopback.drive);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  const editor = container.get(EDITOR);
  await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const layers = container.get(LAYER_SERVICE);

  expect(await editor.importModelFile({ name: PUMP, bytes: await readFile(FUEL_PUMP) })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const pump = editor.snapshot().modelImport?.item;
  if (!pump) throw new Error(`${PUMP} didn't import`);
  const place = async (item: string, [x, z]: Ground) => {
    await chosen(editor, item);
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    editor.chooseItem(null);
  };
  await place(BASEPLATE, [0, 0]);
  const ada = layers.create("Ada", "parts");
  if (!ada.ok) throw new Error("the layer wasn't created");
  layers.setActiveLayer(ada.value);
  await place(pump, ON_PUMP);
  layers.setActiveLayer(BASE_LAYER_ID);
  editor.chooseItem(TRACK_ITEM_ID);
  backend.aim(-320, 600);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-320 + step * 80, 600);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  editor.dropTrackEnd();
  editor.chooseItem(null);

  const selected = () =>
    (editor.snapshot().selection?.members ?? [])
      .map((member) =>
        member.kind === "track" ? TRACK : member.item === pump ? PUMP : member.item,
      )
      .toSorted();
  const said = () => {
    const { tone, detail } = toolHints(editor.snapshot());
    return { selected: selected(), note: editor.snapshot().selectionRefusal, tone, detail };
  };
  const filter = (set: Partial<SelectionFilter>) =>
    editor.setSelectionFilter({ ...ANY_SELECTION, ...set });
  const click = (at: Ground) => {
    backend.aim(...at);
    editor.click(0, 0, 0);
    return said();
  };
  const shiftClick = (at: Ground) => {
    backend.aim(...at);
    editor.toggleSelected(0, 0);
    return said();
  };
  const box = ([corner, opposite]: readonly [Ground, Ground]) => {
    backend.aim(0, 0);
    editor.selectDragStart(...ndcOf(corner), false);
    editor.selectDragMove(...ndcOf(opposite));
    editor.selectDragEnd(...ndcOf(opposite), 0);
    return said();
  };
  const stackPump = async () => {
    await place(pump, ON_PUMP);
    return Math.max(...editor.dump().placements.yPlates);
  };
  const chooseLevel = (plates: number | null) => {
    const camera = container.get(EDITOR_CAMERA);
    camera.setMode("plan");
    for (let ms = 0; ms <= PLAN_VIEW_SHOWN_MS; ms += FRAME_MS) camera.frame(ms);
    const heights = container.get(PLAN_TRACK_HEIGHTS);
    heights.refresh();
    heights.choose(plates);
    return heights.levels()?.chosen;
  };
  const laid = editor.dump().laidTrack.length;
  return {
    editor,
    layers,
    ada: ada.value,
    filter,
    click,
    shiftClick,
    box,
    said,
    laid,
    stackPump,
    chooseLevel,
  };
}

const ADA_ONLY = 'Select is set to layer "Ada" · change it under Select to pick this';
const TRACK_ONLY = "Select is set to Track · change it under Select to pick this";
const MODELS_ONLY = "Select is set to Models · change it under Select to pick this";
const TRACK_ON_ADA = 'Select is set to Track on layer "Ada" · change it under Select to pick this';

it(
  "says the Select filter is set to one layer when a click lands on a piece of another layer, and how many pieces of other layers a box left out",
  async () => {
    const { ada, filter, click, shiftClick, box } = await moduleOnTwoLayers();
    filter({ layer: ada });

    const onBaseplate = click(ON_BASEPLATE);
    const boxed = box(ROUND_THE_MODULE);
    const added = shiftClick(ON_BASEPLATE);
    const onPump = click(ON_PUMP);

    expect({ onBaseplate, boxed, added, onPump }).toMatchObject({
      onBaseplate: { selected: [], note: ADA_ONLY, tone: "warn", detail: ADA_ONLY },
      boxed: { selected: [PUMP], note: "1 part outside the Select filter left out." },
      added: { selected: [PUMP], note: ADA_ONLY },
      onPump: { selected: [PUMP], note: null },
    });
  },
  TIMEOUT_MS,
);

it(
  "says the Select filter is set to Track or Models when a click lands on the other kind, names both halves when both leave the piece out, and counts what a box left out",
  async () => {
    const { ada, filter, click, box, laid } = await moduleOnTwoLayers();
    const track = Array.from({ length: laid }, () => TRACK);

    filter({ kinds: "track" });
    const trackOnly = { onBaseplate: click(ON_BASEPLATE), boxed: box(ROUND_EVERYTHING) };
    filter({ kinds: "models" });
    const modelsOnly = { onTrack: click(ON_TRACK), boxed: box(ROUND_EVERYTHING) };
    filter({ kinds: "track", layer: ada });
    const trackOnAda = {
      onBaseplate: click(ON_BASEPLATE),
      onPump: click(ON_PUMP),
      onTrack: click(ON_TRACK),
    };

    expect(laid).toBeGreaterThan(1);
    expect({ trackOnly, modelsOnly, trackOnAda }).toMatchObject({
      trackOnly: {
        onBaseplate: { selected: [], note: TRACK_ONLY, tone: "warn", detail: TRACK_ONLY },
        boxed: { selected: track, note: "2 pieces outside the Select filter left out." },
      },
      modelsOnly: {
        onTrack: { selected: [], note: MODELS_ONLY },
        boxed: {
          selected: [BASEPLATE, PUMP],
          note: `${laid} track pieces outside the Select filter left out.`,
        },
      },
      trackOnAda: {
        onBaseplate: { selected: [], note: TRACK_ON_ADA },
        onPump: { selected: [], note: TRACK_ONLY },
        onTrack: { selected: [], note: ADA_ONLY },
      },
    });
  },
  TIMEOUT_MS,
);

it(
  "drops the hint once Select is changed, adds no note with Select back on everything, on Select all, for a hidden layer's pieces or for a piece its group brings along, and keeps the locked layer hint for a piece that is locked too",
  async () => {
    const { editor, layers, ada, filter, click, box, said, laid } = await moduleOnTwoLayers();
    const track = Array.from({ length: laid }, () => TRACK);

    filter({ layer: ada });
    click(ON_BASEPLATE);
    filter({});
    const changed = said();
    const everything = { onBaseplate: click(ON_BASEPLATE), boxed: box(ROUND_EVERYTHING) };
    click([900, -900]);
    filter({ layer: ada });
    editor.selectAll();
    const all = said();
    layers.setVisible(BASE_LAYER_ID, false);
    const hidden = { onBaseplate: click(ON_BASEPLATE), boxed: box(ROUND_THE_MODULE) };
    layers.setVisible(BASE_LAYER_ID, true);
    layers.setLocked(BASE_LAYER_ID, true);
    const locked = { onBaseplate: click(ON_BASEPLATE), boxed: box(ROUND_THE_MODULE) };
    layers.setLocked(BASE_LAYER_ID, false);
    filter({});
    box(ROUND_THE_MODULE);
    editor.groupSelection(0);
    filter({ layer: ada });
    const grouped = box(ROUND_THE_MODULE);

    expect(changed).toMatchObject({ selected: [], note: null, tone: "idle" });
    expect(everything).toMatchObject({
      onBaseplate: { selected: [BASEPLATE], note: null },
      boxed: { selected: [BASEPLATE, PUMP, ...track], note: null },
    });
    expect(all).toMatchObject({ selected: [PUMP], note: null });
    expect(hidden).toMatchObject({
      onBaseplate: { selected: [], note: null },
      boxed: { selected: [PUMP], note: null },
    });
    expect(locked).toMatchObject({
      onBaseplate: {
        selected: [],
        note: 'Layer "Parts" is locked · click its lock in Layers to unlock it',
      },
      boxed: { selected: [PUMP], note: "1 part outside the Select filter left out." },
    });
    expect(grouped).toMatchObject({ selected: [BASEPLATE, PUMP], note: null });
  },
  TIMEOUT_MS,
);

it(
  "says nothing of the Select filter when a click or a box meets only pieces off the chosen level, and says it again once every level shows",
  async () => {
    const { filter, click, box, laid, stackPump, chooseLevel } = await moduleOnTwoLayers();
    const raised = await stackPump();
    const meet = () => ({
      onBaseplate: click(ON_BASEPLATE).note,
      across: box(ACROSS_THE_BASEPLATE_ALONE).note,
      round: box(ROUND_EVERYTHING).note,
    });
    const seen = (kinds: SelectionFilter["kinds"]) => {
      filter({ kinds });
      return meet();
    };

    const level = chooseLevel(raised);
    const onLevel = { track: seen("track"), models: seen("models") };
    const every = chooseLevel(null);
    const allLevels = { track: seen("track"), models: seen("models") };

    expect({ raised, level, every }).toEqual({ raised: 9, level: 9, every: null });
    expect(onLevel).toEqual({
      track: {
        onBaseplate: null,
        across: null,
        round: "2 models outside the Select filter left out.",
      },
      models: { onBaseplate: null, across: null, round: null },
    });
    expect(allLevels).toEqual({
      track: {
        onBaseplate: TRACK_ONLY,
        across: "1 part outside the Select filter left out.",
        round: "3 pieces outside the Select filter left out.",
      },
      models: {
        onBaseplate: null,
        across: null,
        round: `${laid} track pieces outside the Select filter left out.`,
      },
    });
  },
  TIMEOUT_MS,
);
