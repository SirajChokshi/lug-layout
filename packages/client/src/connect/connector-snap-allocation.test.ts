import { ASSET_FETCHER } from "@brr/catalog";
import { CANDIDATE_JOINS, CANDIDATE_WORDS, NO_TARGET } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { RAY_NDC_X, SCENE_BACKEND, type LookSettings } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { afterAll, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { IEditor } from "../edit/editor.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { TRACK_PIECE_PREFIX } from "../edit/track-edit-session.ts";
import { generationsAllocatedBy } from "../edit/young-allocation.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { CONNECTOR_SNAP, EDITOR, TRACK_EDIT_SESSION, TRACK_WORLD } from "../tokens.ts";
import { HeldConnectors, type ConnectorAim } from "./connector-snap.ts";

const CURVE = `${TRACK_PIECE_PREFIX}ldraw:74747`;
const SWITCH_ID = "ldraw:75541-f1";
const SWITCH = `${TRACK_PIECE_PREFIX}${SWITCH_ID}`;
const REACH_LDU = 200;
const CURVE_END_HEADING = 1;
const RAY_HEIGHT_LDU = 10_000;
const VIEW_HALF_WIDTH_LDU = 4_000;
const WINDOW_MOVES = 2_000;
const WINDOWS = 7;
const WARM_WINDOWS = 15;
const LOAD_WAIT_MS = 10;
const NO_INLINING: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

class AimedBackend extends RecordingBackend {
  private x = 0;
  private z = 0;

  aim(x: number, z: number): void {
    this.x = x;
    this.z = z;
  }

  override rayThrough(ndcX: number = 0, _ndcY: number = 0, out?: Float64Array): void {
    if (out) this.write(ndcX, out);
  }

  override rayThroughNdc(ndc?: Float64Array, out?: Float64Array): void {
    if (ndc && out) this.write(ndc[RAY_NDC_X] ?? 0, out);
  }

  private write(ndcX: number, out: Float64Array): void {
    out[0] = this.x + ndcX * VIEW_HALF_WIDTH_LDU;
    out[1] = RAY_HEIGHT_LDU;
    out[2] = this.z;
    out[3] = 0;
    out[4] = -1;
    out[5] = 0;
  }
}

function minorCollection(): () => void {
  const collect = globalThis.gc;
  const missing = NO_INLINING.filter((flag) => !process.execArgv.includes(flag));
  if (!collect || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${[...missing, ...(collect ? [] : ["--expose-gc"])].join(" and ")}`,
    );
  }
  return () => collect({ type: "minor", execution: "sync" });
}

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

interface PerMove {
  readonly young: number;
  readonly old: number;
  readonly collections: number;
}

function bytesPerMove(minor: () => void, moves: (window: number) => void): PerMove {
  let counted = 0;
  const probeOnly = () => {
    for (let m = 0; m < WINDOW_MOVES; m++) counted++;
  };
  for (let w = 0; w < WARM_WINDOWS; w++) moves(w);
  const young: number[] = [];
  const old: number[] = [];
  const probeYoung: number[] = [];
  const probeOld: number[] = [];
  let collections = 0;
  for (let w = 0; w < WINDOWS; w++) {
    minor();
    const probe = generationsAllocatedBy(probeOnly);
    minor();
    const window = generationsAllocatedBy(() => moves(w));
    probeYoung.push(probe.young);
    probeOld.push(probe.old);
    young.push(window.young);
    old.push(window.old);
    collections += window.collections + probe.collections;
  }
  return {
    young: Math.round((median(young) - median(probeYoung)) / WINDOW_MOVES),
    old: Math.round((median(old) - median(probeOld)) / WINDOW_MOVES),
    collections,
  };
}

afterAll(() => {
  vi.unstubAllGlobals();
});

async function switchHeldBesideACurve(): Promise<{
  readonly editor: IEditor;
  readonly backend: AimedBackend;
  readonly end: { readonly xLdu: number; readonly zLdu: number };
  readonly container: Container;
}> {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: { layout: { bytes: await engineModuleBytes("layout") }, compiler: null },
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const backend = new AimedBackend();
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  while (editor.snapshot().engine.layout.state === "loading") {
    await new Promise((resolve) => setTimeout(resolve, LOAD_WAIT_MS));
  }
  editor.chooseItem(CURVE);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const end = editor.dump().trackEnds.find((open) => open.heading === CURVE_END_HEADING);
  if (!end) throw new Error("the laid curve has no 22.5 degree open end");
  editor.chooseItem(SWITCH);
  return { editor, backend, end, container };
}

it("aims the layout engine at a laid curve's 22.5 degree end and reads its candidates for no bytes in either generation, within reach and with unlimited reach, and a switch held snapped there is shown across stud cells for no more bytes than held still, a minor collection before every window and V8 inlining nothing", async () => {
  const minor = minorCollection();
  const { editor, end, container } = await switchHeldBesideACurve();
  const drawing = container.get(TRACK_WORLD).drawing();
  if (!drawing) throw new Error("the editor has no track drawing");
  const snap = container.get(CONNECTOR_SNAP);
  const switchIndex = drawing
    .pieceParts()
    .find((part) => part.piece.id === SWITCH_ID)?.catalogIndex;
  if (switchIndex === undefined) throw new Error(`${SWITCH_ID} is not drawable`);
  const held = new HeldConnectors(
    "track",
    drawing.arrangementOfPiece(switchIndex).ends.map((pose) => ({ pose, yPlates: 0 })),
  );
  const aim: ConnectorAim = {
    xLdu: 0,
    zLdu: 0,
    yPlates: 0,
    heading: 0,
    anchor: 0,
    reachLdu: REACH_LDU,
    behindLdu: REACH_LDU,
    risePlates: Number.POSITIVE_INFINITY,
    targetPlacement: NO_TARGET,
    target: NO_TARGET,
  };
  let found = 0;
  const aimedAt = (reachLdu: number) => () => {
    aim.reachLdu = reachLdu;
    aim.behindLdu = reachLdu;
    for (let m = 0; m < WINDOW_MOVES; m++) {
      aim.xLdu = Math.round(end.xLdu / STUD_LDU) * STUD_LDU + ((m % 3) - 1) * STUD_LDU;
      aim.zLdu = Math.round(end.zLdu / STUD_LDU) * STUD_LDU + ((m % 5) - 2) * STUD_LDU;
      const count = snap.aim(drawing, held, aim);
      const words = snap.candidates();
      for (let c = 0; c < count; c++) found += words[c * CANDIDATE_WORDS + CANDIDATE_JOINS] ?? 0;
    }
  };
  const session = container.get(TRACK_EDIT_SESSION);
  const endX = Math.round(end.xLdu / STUD_LDU) * STUD_LDU;
  const endZ = Math.round(end.zLdu / STUD_LDU) * STUD_LDU;
  const acrossCells = () => {
    for (let m = 0; m < WINDOW_MOVES; m++) {
      const x = endX + ((m % 3) - 1) * STUD_LDU;
      const z = endZ + ((m % 5) - 2) * STUD_LDU;
      session.showHeld(true, x, z, x, z);
    }
  };
  const stillOnOneSpot = () => {
    for (let m = 0; m < WINDOW_MOVES; m++) session.showHeld(true, endX, endZ, endX, endZ);
  };

  const withinReach = bytesPerMove(minor, aimedAt(REACH_LDU));
  const unlimited = bytesPerMove(minor, aimedAt(Number.POSITIVE_INFINITY));
  const moving = bytesPerMove(minor, acrossCells);
  const snappedWhileMoving = editor.snapshot().track?.held?.snapped;
  const still = bytesPerMove(minor, stillOnOneSpot);

  expect({
    withinReach,
    unlimited,
    foundJoins: found > 0,
    snappedWhileMoving,
    movingCostsNoMoreThanStill: {
      young: moving.young <= still.young,
      old: moving.old <= still.old,
      collections: moving.collections,
    },
  }).toEqual({
    withinReach: { young: 0, old: 0, collections: 0 },
    unlimited: { young: 0, old: 0, collections: 0 },
    foundJoins: true,
    snappedWhileMoving: true,
    movingCostsNoMoreThanStill: { young: true, old: true, collections: 0 },
  });
}, 240_000);
