import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { measureSteady, type PerCallAllocation } from "@brr/config/allocation";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, HOLE_PINS, MODEL_IMPORTER } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { layoutEngine } from "../engine/layout-engine.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const ONE_STUD_INTO_IT = 640 - 20;
const REFUSED_CLICK: PerCallAllocation = { young: 1778.44, old: 0 };
const CLICK_WINDOWS = {
  windowCalls: 400,
  warmWindows: 10,
  maxWindows: 200,
  budgetMs: 300_000,
  confirmCalls: 2_000,
};
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

class AimedBackend extends RecordingBackend {
  private aimX = 0;
  private aimZ = 0;

  aim(x: number, z: number): void {
    this.aimX = x;
    this.aimZ = z;
  }

  override rayThrough(ndcX = 0, ndcY = 0, out?: Float64Array): void {
    if (!out) return;
    out[0] = this.aimX + ndcX * NDC_SPAN_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.aimZ - ndcY * NDC_SPAN_LDU;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
}

function beyond(more: PerCallAllocation, than: PerCallAllocation): PerCallAllocation {
  return {
    young: Math.max(0, more.young - than.young),
    old: Math.max(0, more.old - than.old),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("clicks a pasted baseplate held one stud into a placed one, refused there with nothing to mate, again and again on that stud, allocating at most 1,778.44 young bytes and no old bytes per click in precise placement, which never looks for a mated pose, and no more in magnetic placement, which looks once for the stud, with inlining off", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const backend = new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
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
  await container.get(HOLE_PINS).start();
  await chosen(editor, BASEPLATE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(null);
  editor.click(0, 0, 0);
  editor.copySelection();
  editor.pasteClipboard();
  backend.aim(ONE_STUD_INTO_IT, 0);
  let clickedAt = 0;
  const clickAgain = () => {
    editor.click(0, 0, clickedAt++);
  };
  const perClick = (mode: "assist" | "precise") => {
    editor.setPlacementMode(mode);
    editor.pointerMove(0, 0);
    const gesture = editor.snapshot().gesture;
    const refusal = gesture?.kind === "paste" ? gesture.refusal : null;
    return { refusal, allocation: measureSteady(clickAgain, CLICK_WINDOWS) };
  };

  const precise = perClick("precise");
  const magnetic = perClick("assist");

  expect({
    preciseRefusal: precise.refusal,
    magneticRefusal: magnetic.refusal,
    stillHeld: editor.snapshot().gesture?.kind,
    preciseBeyondRefusedClick: beyond(precise.allocation, REFUSED_CLICK),
    magneticBeyondPrecise: beyond(magnetic.allocation, precise.allocation),
  }).toEqual({
    preciseRefusal: "3811 Baseplate 32 × 32, Green: overlaps another 3811 Baseplate 32 × 32, Green",
    magneticRefusal:
      "3811 Baseplate 32 × 32, Green: overlaps another 3811 Baseplate 32 × 32, Green",
    stillHeld: "paste",
    preciseBeyondRefusedClick: { young: 0, old: 0 },
    magneticBeyondPrecise: { young: 0, old: 0 },
  });
}, 600_000);
