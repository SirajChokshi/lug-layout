import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { installTestLayoutNow, layoutConfig } from "../layout/layout-module.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { AimedBackend } from "./aimed-backend.test-support.ts";
import { BundleDirectoryFetcher, NO_LOOK } from "./headless-editor.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";
import type { TrackEndView } from "./track-drawing.ts";

const TRACK_SYSTEM = "ldraw:74746";
const SWITCH_ITEM = "track-piece:ldraw:75541-f2";
const SEAM_LDU = 800;
const STUD = 20;
const STRAIGHT_LDU = 16 * STUD;
const SWITCH_Z = -200;
const SWITCH_X = -160;
const SWITCH_X_OFF_THE_SEAM = -320;
const MAINLINE_Z = 1200;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function yardBesideASeam(switchX: number) {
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
  installTestLayoutNow(container);
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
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
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({
    minX: -4 * SEAM_LDU,
    minZ: -2 * SEAM_LDU,
    maxX: SEAM_LDU,
    maxZ: 2 * SEAM_LDU,
  });
  plans.drawTable({
    minX: SEAM_LDU,
    minZ: -2 * SEAM_LDU,
    maxX: 5 * SEAM_LDU,
    maxZ: 2 * SEAM_LDU,
  });
  editor.chooseItem(SWITCH_ITEM);
  backend.aim(switchX, SWITCH_Z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  editor.chooseItem(trackToolId(TRACK_SYSTEM));
  const drawing = container.get(TRACK_WORLD).drawing();
  if (drawing === null) throw new Error("no track is drawn");
  drawing.aimTables(plans.tableRegions());
  const [start, through, branch] = drawing.openEnds();
  if (!start || !through || !branch || branch.heading % 4 === 0) {
    throw new Error("the switch has no diverging leg and through end");
  }
  const draw = (fromX: number, toX: number, z: number) => {
    backend.aim(fromX, z);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(toX, z);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
  };
  const extend = (end: TrackEndView, turn: "straight" | "left") => {
    backend.aim(end.xLdu, end.zLdu);
    editor.pointerMove(0, 0);
    editor.extendTrack(turn, 0);
  };
  const focus = (end: TrackEndView) =>
    drawing.extension.focusOn(drawing.endNear(end.xLdu, end.zLdu, null));
  const endIndex = (x: number, z: number) =>
    drawing.openEnds().findIndex((end) => Math.abs(end.xLdu - x) < 1 && Math.abs(end.zLdu - z) < 1);
  const closuresAt = (end: number) => {
    drawing.closer.advance(Number.POSITIVE_INFINITY);
    return drawing.closer
      .closures()
      .filter((closure) => closure.from === end || closure.to === end);
  };
  const seamRows = () => plans.issues(planId).filter((issue) => issue.rule === "trackSeam").length;
  return { editor, drawing, branch, through, draw, extend, focus, endIndex, closuresAt, seamRows };
}

it("keeps a siding's W extension, its preview, the next piece it suggests and a loop closure joining it clear of a table seam, and lets a mainline's extension cross it", async () => {
  const yard = await yardBesideASeam(SWITCH_X);
  const { editor, drawing, branch, through } = yard;
  yard.focus(branch);
  const suggested = drawing.extension.chosen();
  const suggestedOffer = drawing.extensionPlan();
  drawing.extension.choose("straight");
  const sidingOffer = drawing.extensionPlan();
  const sidingPreviewSeams = drawing.ghost()?.seams ?? 0;
  const joining = yard.closuresAt(2);
  const joiningSiding = joining.map((closure) => drawing.loopPlan(closure.key));
  const listed = new Set(drawing.loops().closures.map((closure) => closure.key));
  const joiningListed = joining.filter((closure) => listed.has(closure.key)).length;
  drawing.extension.focusOn(null);
  yard.focus(through);
  drawing.extension.choose("straight");
  const mainlineOffer = drawing.extensionPlan();
  drawing.extension.focusOn(null);
  yard.extend(branch, "straight");
  const afterSiding = editor.dump().laidTrack.length;
  yard.extend(through, "straight");
  const afterMainline = editor.dump().laidTrack.length;
  yard.draw(0, 2 * STRAIGHT_LDU, MAINLINE_Z);
  const mainlineEnd = drawing.openEnds()[yard.endIndex(2 * STRAIGHT_LDU, MAINLINE_Z)];
  if (!mainlineEnd) throw new Error("the mainline run has no east end");
  const rowsBefore = yard.seamRows();
  yard.extend(mainlineEnd, "straight");

  expect({
    suggestedClear: suggested === null || suggestedOffer !== null,
    sidingOffer: sidingOffer === null,
    sidingPreviewSeams,
    joiningSiding: {
      found: joiningSiding.length > 0,
      listed: joiningListed,
      laid: joiningSiding.filter((plan) => plan !== null).length,
    },
    mainlineOffer: mainlineOffer?.change.lay.length ?? 0,
    afterSiding,
    afterMainline,
    mainlineCrossing: yard.seamRows() - rowsBefore,
  }).toEqual({
    suggestedClear: true,
    sidingOffer: true,
    sidingPreviewSeams: 0,
    joiningSiding: { found: true, listed: 0, laid: 0 },
    mainlineOffer: 1,
    afterSiding: 1,
    afterMainline: 2,
    mainlineCrossing: 1,
  });
});

it("offers no loop closure that leaves a siding across a table seam, and still offers and closes a mainline's closure across it with the seam row in Checks", async () => {
  const yard = await yardBesideASeam(SWITCH_X_OFF_THE_SEAM);
  const { editor, drawing, branch } = yard;
  yard.extend(branch, "left");
  const siding = drawing.openEnds()[2];
  if (!siding) throw new Error("the siding has no far end");
  const sidingX = Math.round(siding.xLdu / STUD) * STUD;
  const sidingZ = Math.round(siding.zLdu / STUD) * STUD;
  yard.draw(sidingX + 4 * STRAIGHT_LDU, sidingX + 2 * STRAIGHT_LDU, sidingZ);
  yard.draw(0, 2 * STRAIGHT_LDU, MAINLINE_Z);
  yard.draw(6 * STRAIGHT_LDU, 4 * STRAIGHT_LDU, MAINLINE_Z);
  const sidingIndex = yard.endIndex(sidingX, sidingZ);
  const leaving = yard.closuresAt(sidingIndex).filter((closure) => closure.from === sidingIndex);
  const fromSiding = leaving.map((closure) => drawing.loopPlan(closure.key));
  const listed = new Set(drawing.loops().closures.map((closure) => closure.key));
  const mainlineIndex = yard.endIndex(2 * STRAIGHT_LDU, MAINLINE_Z);
  const mainline = yard
    .closuresAt(mainlineIndex)
    .find((closure) => closure.to === yard.endIndex(4 * STRAIGHT_LDU, MAINLINE_Z));
  if (!mainline) throw new Error("the mainline gap offers no closure");
  const rowsBefore = yard.seamRows();
  const piecesBefore = editor.dump().laidTrack.length;
  editor.closeTrackLoop(mainline.key, 0);

  expect({
    fromSiding: {
      found: fromSiding.length > 0,
      listed: leaving.filter((closure) => listed.has(closure.key)).length,
      laid: fromSiding.filter((plan) => plan !== null).length,
    },
    mainlineClosed: editor.dump().laidTrack.length - piecesBefore,
    mainlineCrossing: yard.seamRows() - rowsBefore,
  }).toEqual({
    fromSiding: { found: true, listed: 0, laid: 0 },
    mainlineClosed: mainline.moves.length,
    mainlineCrossing: 1,
  });
});
