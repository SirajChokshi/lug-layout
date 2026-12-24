import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { CANDIDATE_JOINS, CANDIDATE_WORDS } from "@brr/domain";
import {
  attachPose16,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  STUD_LDU,
  ZETA16_ORDER,
} from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { writeCandidateLatticePose } from "../connect/connector-snap.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import {
  CONNECTOR_SNAP,
  EDITOR,
  MODEL_IMPORTER,
  PLACEABLE_CATALOG,
  TRACK_WORLD,
} from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const QUARTER_TURNS = 4;
const RUN_STRAIGHTS = 3;
const AWAY_STUDS = 200;
const SWEEP_STUDS = 3;
const SWEEP_PLATES = [0, 1];
const RAY_HEIGHT_LDU = 10_000;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

function usersFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test (a user's file written at test time from official parts)",
      ...lines,
      "",
    ].join("\n"),
  );
}

const WIDE_HALT = usersFile("my-wide-halt.ldr", [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  ...[-240, -80, 80, 240].flatMap((x) => [
    `1 71 ${x} 0 -110 1 0 0 0 1 0 0 0 1 3460.dat`,
    `1 71 ${x} 0 -130 1 0 0 0 1 0 0 0 1 3460.dat`,
  ]),
]);

type HeldItem = (editor: Editor) => Promise<string>;

function usersImport(file: string, bytes: () => Promise<Uint8Array>): HeldItem {
  return async (editor) => {
    expect(await editor.importModelFile({ name: file, bytes: await bytes() })).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${file} didn't import`);
    return item;
  };
}

const wideHalt = usersImport("my-wide-halt.ldr", async () => WIDE_HALT);

const HELD_MODELS = [
  {
    model: "a user's my-wide-halt.ldr",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 0,
    crowded: false,
  },
  {
    model: "a user's my-twin-line-yard.ldr",
    item: usersImport(
      "my-twin-line-yard.ldr",
      async () => new Uint8Array(await readFile(new URL("my-twin-line-yard.ldr", TEST_DATA))),
    ),
    straight: "ldraw:74746",
    rot: 1,
    crowded: false,
  },
  {
    model: "palette 7936-1, a level crossing with road of its own,",
    item: async () => "omr:7936-1",
    straight: "ldraw:53401",
    rot: 0,
    crowded: false,
  },
  {
    model: "a user's my-wide-halt.ldr, turned,",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 3,
    crowded: false,
  },
  {
    model: "a user's my-wide-halt.ldr, at a laid point two ends already crowd,",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 0,
    crowded: true,
  },
] as const;

class DownAtTheOrigin extends RecordingBackend {
  override rayThrough(_ndcX?: number, _ndcY?: number, out?: Float64Array): void {
    out?.set([0, RAY_HEIGHT_LDU, 0, 0, -1, 0]);
  }
}

interface CursorPose {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

function sweepAround(rot: number): ReadonlyArray<CursorPose> {
  const poses: CursorPose[] = [];
  for (let turn = 0; turn < QUARTER_TURNS; turn++) {
    for (const yPlates of SWEEP_PLATES) {
      for (let x = -SWEEP_STUDS; x <= SWEEP_STUDS; x++) {
        for (let z = -SWEEP_STUDS; z <= SWEEP_STUDS; z++) {
          poses.push({
            x: x * STUD_LDU,
            z: z * STUD_LDU,
            yPlates,
            rot: (rot + turn) % QUARTER_TURNS,
          });
        }
      }
    }
  }
  return poses;
}

it.for(HELD_MODELS)(
  "counts the joins of $model held at $rot quarter turns by a laid run through the editor's placement query: one at the join, none off it, raised or turned, and none anywhere else swept around it",
  { timeout: 240_000 },
  async ({ model, item: heldItem, straight, rot, crowded }) => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const container = new Container();
    container.load(
      ...mainThreadModules({
        bundleBaseUrl: "unused",
        disclaimer: "unused",
        engine: { layout: { bytes: await engineModuleBytes("layout") }, compiler: null, sim: null },
      }),
    );
    container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
    container.rebind(SCENE_BACKEND).toConstantValue(new DownAtTheOrigin());
    container
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
    const editor = container.get(EDITOR);
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    const canvas = {
      clientWidth: 640,
      clientHeight: 480,
      dataset: {},
    } as unknown as HTMLCanvasElement;
    await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
    await vi.waitFor(() => expect(editor.snapshot().engine.layout.state).not.toBe("loading"), {
      timeout: 60_000,
    });
    const item = await heldItem(editor);
    await chosen(editor, item);
    const placeable = container
      .get(PLACEABLE_CATALOG)
      .placeables()
      .find((candidate) => candidate?.id === item);
    const trackWorld = container.get(TRACK_WORLD);
    const drawing = trackWorld.drawing();
    const carried = placeable ? trackWorld.modelTrack(placeable) : undefined;
    const end = carried?.openEnds[0];
    if (!placeable || !drawing || !carried || !end) {
      throw new Error(`${model} has no open end`);
    }
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    const turnedEnd = pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading);
    const bundle = await container
      .get(PART_BUNDLE_LOADER)
      .load("standard", (part) => part.role === "track");
    const entry = catalogPieceOf(bundle, straight).connectors[0]?.pose;
    if (!entry) throw new Error(`${straight} has no entry connector`);
    const run = chainedPoses(
      bundle,
      attachPose16(entry, turnedEnd),
      Array.from({ length: RUN_STRAIGHTS }, () => straight),
    );
    const laid = crowded ? [...run, ...run.slice(0, 1)] : run;
    for (const [partId, placement] of laid) {
      const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
      drawing.applyTrack(
        drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
      );
    }
    trackWorld.ensureObstacles();
    editor.pointerMove(0, 0);

    const host = editor["query"]["host"];
    const snap = container.get(CONNECTOR_SNAP);
    const counts = { trackEnds: 0, trackJoins: 0 };
    const counted = (pose: CursorPose): number => {
      host.trackJoins(placeable, pose, counts);
      return counts.trackJoins;
    };
    const named = {
      away: counted({ x: AWAY_STUDS * STUD_LDU, z: AWAY_STUDS * STUD_LDU, yPlates: 0, rot }),
      atTheJoin: counted({ x: 0, z: 0, yPlates: 0, rot }),
      twoStudsOff: counted({ x: 0, z: -2 * STUD_LDU, yPlates: 0, rot }),
      aPlateUp: counted({ x: 0, z: 0, yPlates: 1, rot }),
      turnedAQuarter: counted({ x: 0, z: 0, yPlates: 0, rot: (rot + 1) % QUARTER_TURNS }),
    };
    const swept = sweepAround(rot).map(counted);
    const sweep = { poses: swept.length, joining: swept.filter((joins) => joins > 0).length };
    const connected = editor["connectedOf"](placeable);
    const snapCandidateJoinsAtTheJoin = (): number | null => {
      const aimed = vi.spyOn(snap, "aim");
      host.trackJoinPose(placeable, connected, { x: 0, z: -2 * STUD_LDU, yPlates: 0, rot }, 0, {
        connectorJoints: 0,
        trackJoins: 0,
      });
      const found = aimed.mock.results.at(-1)?.value ?? 0;
      aimed.mockRestore();
      const words = snap.candidates();
      const spot = { x: 0, z: 0, yPlates: 0, rot: 0 };
      for (let i = 0; i < found; i++) {
        if (!writeCandidateLatticePose(words, i, spot)) continue;
        if (spot.x === 0 && spot.z === 0 && spot.yPlates === 0 && spot.rot === rot) {
          return words[i * CANDIDATE_WORDS + CANDIDATE_JOINS] ?? null;
        }
      }
      return null;
    };
    const joinsThere = crowded ? 0 : 1;
    expect({
      layoutModule: editor.snapshot().engine.layout.state,
      ...named,
      sweep,
      snapCandidateJoinsAtTheJoin: snapCandidateJoinsAtTheJoin(),
    }).toEqual({
      layoutModule: "loaded",
      away: 0,
      atTheJoin: joinsThere,
      twoStudsOff: 0,
      aPlateUp: 0,
      turnedAQuarter: 0,
      sweep: { poses: sweep.poses, joining: joinsThere },
      snapCandidateJoinsAtTheJoin: joinsThere,
    });
  },
);
