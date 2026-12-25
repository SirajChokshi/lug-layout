import { ASSET_FETCHER } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { CANDIDATE_JOINS, CANDIDATE_WORDS, NO_ANCHOR, NO_TARGET } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { RAY_NDC_X, SCENE_BACKEND, type LookSettings } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { IEditor } from "../edit/editor.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import type { TrackDrawing } from "../edit/track-drawing.ts";
import { TRACK_PIECE_PREFIX, type ITrackEditSession } from "../edit/track-edit-session.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { CONNECTOR_SNAP, EDITOR, TRACK_EDIT_SESSION, TRACK_WORLD } from "../tokens.ts";
import {
  HeldConnectors,
  writeCandidateLatticePose,
  type ConnectorAim,
  type IConnectorSnap,
  type LatticeSpot,
} from "./connector-snap.ts";

const CURVE = `${TRACK_PIECE_PREFIX}ldraw:74747`;
const STRAIGHT_ID = "ldraw:74746";
const SWITCH_ID = "ldraw:75541-f1";
const SWITCH = `${TRACK_PIECE_PREFIX}${SWITCH_ID}`;
const CURVE_END_HEADING = 1;
const REACH_LDU = 200;
const RAY_HEIGHT_LDU = 10_000;
const VIEW_HALF_WIDTH_LDU = 4_000;
const WINDOW_CALLS = 2_000;
const WARM_WINDOWS = 20;
const WINDOWS = 7;
const LEAK_EVERY = 100;
const LOAD_WAIT_MS = 10;
const QUIET: HeapAllocation = { young: 0, old: 0, collections: 0 };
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

function aimOf(reachLdu: number, anchor: number): ConnectorAim {
  return {
    xLdu: 0,
    zLdu: 0,
    yPlates: 0,
    heading: 0,
    anchor,
    reachLdu,
    behindLdu: reachLdu,
    risePlates: Number.POSITIVE_INFINITY,
    targetPlacement: NO_TARGET,
    target: NO_TARGET,
    screen: null,
  };
}

function windowsOf(run: () => void): ReadonlyArray<HeapAllocation> {
  return allocationWindows(run, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_WINDOWS,
    windows: WINDOWS,
  });
}

interface Laid {
  readonly editor: IEditor;
  readonly drawing: TrackDrawing;
  readonly snap: IConnectorSnap;
  readonly session: ITrackEditSession;
  readonly endX: number;
  readonly endZ: number;
}

async function switchHeldBesideACurve(): Promise<Laid> {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: {
        layout: { bytes: await engineModuleBytes("layout") },
        compiler: null,
        sim: null,
        plan: null,
      },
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
  const drawing = container.get(TRACK_WORLD).drawing();
  if (!end || !drawing) throw new Error("the laid curve has no 22.5 degree open end");
  editor.chooseItem(SWITCH);
  return {
    editor,
    drawing,
    snap: container.get(CONNECTOR_SNAP),
    session: container.get(TRACK_EDIT_SESSION),
    endX: Math.round(end.xLdu / STUD_LDU) * STUD_LDU,
    endZ: Math.round(end.zLdu / STUD_LDU) * STUD_LDU,
  };
}

function heldEnds(drawing: TrackDrawing, id: string, count: number): HeldConnectors {
  const index = drawing.pieceParts().find((part) => part.piece.id === id)?.catalogIndex;
  if (index === undefined) throw new Error(`${id} is not drawable`);
  const ends = drawing.arrangementOfPiece(index).ends.slice(0, count);
  return new HeldConnectors(
    count === 1 ? "quarter-turn" : "track",
    ends.map((pose) => ({ pose, yPlates: 0 })),
  );
}

let laid: Laid;
let found = 0;

beforeAll(async () => {
  laid = await switchHeldBesideACurve();
}, 120_000);

afterAll(() => {
  vi.unstubAllGlobals();
});

function aimingAtTheCurveEnd(reachLdu: number): () => void {
  const { drawing, snap, endX, endZ } = laid;
  const held = heldEnds(drawing, SWITCH_ID, 3);
  const aim = aimOf(reachLdu, 0);
  let step = 0;
  return () => {
    step++;
    aim.xLdu = endX + ((step % 3) - 1) * STUD_LDU;
    aim.zLdu = endZ + ((step % 5) - 2) * STUD_LDU;
    const count = snap.aim(drawing, held, aim);
    const words = snap.candidates();
    for (let c = 0; c < count; c++) found += words[c * CANDIDATE_WORDS + CANDIDATE_JOINS] ?? 0;
  };
}

describe("the held-part snap path, counted in both generations after a minor collection, with V8 inlining nothing", () => {
  it("aims the layout engine at a laid curve's 22.5 degree end and reads its candidates for exactly the bytes of an empty call in every window, within reach and with unlimited reach", () => {
    found = 0;
    const withinReach = windowsOf(aimingAtTheCurveEnd(REACH_LDU));
    const unlimited = windowsOf(aimingAtTheCurveEnd(Number.POSITIVE_INFINITY));

    expect({ withinReach, unlimited, foundJoins: found > 0 }).toEqual({
      withinReach: Array.from({ length: WINDOWS }, () => QUIET),
      unlimited: Array.from({ length: WINDOWS }, () => QUIET),
      foundJoins: true,
    });
  }, 240_000);

  it("reads a sparse leak of one small object every 100th aim in every window", () => {
    const aim = aimingAtTheCurveEnd(REACH_LDU);
    const kept: object[] = [];
    let calls = 0;
    const leaking = windowsOf(() => {
      aim();
      calls++;
      if (calls % LEAK_EVERY === 0) kept[0] = { calls, leak: true };
    });

    expect(leaking.map(({ young, collections }) => young > 0 && collections === 0)).toEqual(
      Array.from({ length: WINDOWS }, () => true),
    );
  }, 240_000);

  it("decodes a held model's quarter-turn candidates beside the curve's other end into one reused pose for exactly the bytes of an empty call in every window", () => {
    const { drawing, snap } = laid;
    const held = heldEnds(drawing, STRAIGHT_ID, 1);
    const aim = aimOf(REACH_LDU, NO_ANCHOR);
    const spot: LatticeSpot = { x: 0, z: 0, yPlates: 0, rot: 0 };
    let decoded = 0;
    let step = 0;
    const decoding = windowsOf(() => {
      step++;
      aim.xLdu = -STUD_LDU * (1 + (step % 2));
      aim.zLdu = 0;
      const count = snap.aim(drawing, held, aim);
      const words = snap.candidates();
      for (let c = 0; c < count; c++) {
        if (writeCandidateLatticePose(words, c, spot)) decoded++;
      }
    });

    expect({ decoding, decoded: decoded > 0, turnedRound: spot.rot }).toEqual({
      decoding: Array.from({ length: WINDOWS }, () => QUIET),
      decoded: true,
      turnedRound: 2,
    });
  }, 240_000);

  it("shows a switch held snapped at the curve's end across stud cells for exactly the bytes it takes held still, window by window", () => {
    const { session, endX, endZ } = laid;
    let step = 0;
    const moving = windowsOf(() => {
      step++;
      const x = endX + ((step % 3) - 1) * STUD_LDU;
      const z = endZ + ((step % 5) - 2) * STUD_LDU;
      session.showHeld(true, x, z, x, z);
    });
    const snappedWhileMoving = laid.editor.snapshot().track?.held?.snapped;
    const still = windowsOf(() => session.showHeld(true, endX, endZ, endX, endZ));

    expect({ moving, snappedWhileMoving }).toEqual({ moving: still, snappedWhileMoving: true });
  }, 240_000);
});
