import {
  INHERIT_COLOR,
  type PartAsset,
  type PartMesh,
  type StudPrimitiveAsset,
} from "@brr/catalog";
import { CHUNK_LDU } from "@brr/math";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import {
  VIEW_FLOATS,
  writePerspectiveView,
  type ChunkInstances,
  type FrameStats,
  type LookSettings,
  type WorldBox,
} from "../scene-backend.ts";
import { RecordingGpu, type DrawnRun } from "./recording-gpu.test-support.ts";
import { KEPT_GENERATIONS } from "./retired-rows.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const PLAIN_LOOK: LookSettings = {
  plastic: true,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const DEFAULT_LOOK: LookSettings = { ...PLAIN_LOOK, outlines: true, bevel: true };
const CHUNKS = 3;
const PART_LDU = 20;
const BACKGROUND_FLOOR_AND_TABLE = 3;
const RED = 0;
const GLASS = 1;
const EYE_HEIGHT_LDU = 4_000;
const PART_AND_STUD_ROWS = 2;
const NEXT_ORIGIN_CHUNKS = 9;
const MATRIX_FLOATS = 12;
const BOX: WorldBox = { minX: 0, minY: 0, minZ: 0, maxX: 40, maxY: 40, maxZ: 40 };

function triangle(): PartMesh {
  return {
    positions: Float32Array.of(0, 0, 0, PART_LDU, 0, 0, 0, PART_LDU, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
  };
}

function part(id: string): PartAsset {
  return {
    id,
    title: id,
    role: "detail",
    boundsMin: [0, 0, 0],
    boundsMax: [PART_LDU, PART_LDU, PART_LDU],
    producedColor: undefined,
    producedColors: undefined,
    mesh: triangle(),
    studPrimitiveIndex: new Uint8Array(0),
    studColors: new Uint16Array(0),
    studMatrices: new Float32Array(0),
    technic: null,
    rolling: null,
    topSurface: null,
    outline: null,
  };
}

const STUD: StudPrimitiveAsset = {
  mesh: {
    positions: Float32Array.of(0, 0, 0, 4, 0, 0, 0, 4, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    indices: Uint32Array.of(0, 1, 2),
  },
};
const COLORS = plasticColors(Uint8Array.of(200, 0, 0, 0, 0, 200), Uint8Array.of(255, 128));

function turnedBy(quarterTurns: number): ReadonlyArray<number> {
  return quarterTurns === 0
    ? [1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 40]
    : [0, 0, 1, 40, 0, 1, 0, 0, -1, 0, 0, 40];
}

function chunk(index: number, bricks: number, color = RED, quarterTurns = 0): ChunkInstances {
  const matrices = new Float32Array(bricks * MATRIX_FLOATS);
  for (let n = 0; n < bricks; n++) matrices.set(turnedBy(0), n * MATRIX_FLOATS);
  return {
    originX: index * CHUNK_LDU,
    originZ: 0,
    count: bricks,
    partIndex: new Uint16Array(bricks),
    colorIndex: new Uint16Array(bricks).fill(color),
    matrices,
    voxelized: new Uint8Array(bricks),
    studs: {
      count: 1,
      primitiveIndex: new Uint8Array(1),
      colorIndex: Uint16Array.of(color),
      matrices: Float32Array.from(turnedBy(quarterTurns)),
    },
  };
}

function frameStats(): FrameStats {
  return {
    drawCalls: 0,
    triangles: 0,
    nearChunks: 0,
    midChunks: 0,
    farChunks: 0,
    nearestStudPitchPx: 0,
    renderOriginChunkX: 0,
    renderOriginChunkZ: 0,
    rebaseCount: 0,
  };
}

function counted({ drawCalls, triangles }: FrameStats): unknown {
  return { drawCalls, triangles };
}

const looked = new Float64Array(VIEW_FLOATS);

function look(backend: ThreeSceneBackend, eyeX = 0, atX = eyeX + CHUNK_LDU): void {
  writePerspectiveView(looked, eyeX, EYE_HEIGHT_LDU, EYE_HEIGHT_LDU, atX, 0, 0);
  backend.setView(looked);
}

interface Street {
  readonly gpu: RecordingGpu;
  readonly backend: ThreeSceneBackend;
  readonly frame: () => FrameStats;
}

async function street(settings: LookSettings): Promise<Street> {
  const gpu = new RecordingGpu();
  const backend = new ThreeSceneBackend();
  await backend.init({
    canvas: gpu.canvas(),
    api: "webgpu",
    pixelRatio: 1,
    antialias: false,
    look: settings,
  });
  backend.setPalette({
    detailed: { parts: [part("a")], studPrimitives: [STUD] },
    colors: COLORS,
    ldrawColors: new Map(),
  });
  backend.setFarStuds([STUD]);
  backend.setPartMeshes([{ index: 0, level: "far", part: part("a") }]);
  look(backend);
  for (let index = 0; index < CHUNKS; index++) backend.setChunk(index, chunk(index, 1));
  const frame = (): FrameStats => {
    const stats = frameStats();
    gpu.startFrame();
    backend.renderFrame(stats);
    return stats;
  };
  frame();
  return { gpu, backend, frame };
}

function scenePassOf(gpu: RecordingGpu): ReadonlyArray<DrawnRun> {
  return gpu.passes.find(({ runs }) => runs.some(([kind]) => kind === "replayed"))?.runs ?? [];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("replays a view's chunks after the ground, which has no depth to stop it covering them, and before the glass seen in front of them", async () => {
  const { gpu, backend, frame } = await street(DEFAULT_LOOK);
  backend.setGround({
    topYLdu: 0,
    floorYLdu: -1_000,
    grid: false,
    table: { minX: 0, minZ: 0, maxX: CHUNK_LDU, maxZ: CHUNK_LDU },
  });
  backend.setChunk(1, chunk(1, 1, GLASS));
  frame();
  look(backend, 1);
  frame();

  expect(scenePassOf(gpu)).toEqual([
    ["encoded", BACKGROUND_FLOOR_AND_TABLE],
    ["replayed", CHUNKS - 1],
    ["encoded", 1],
  ]);
});

describe("records again", () => {
  it.each<{
    readonly what: string;
    readonly change: (backend: ThreeSceneBackend) => void;
    readonly recorded: number;
  }>([
    { what: "nothing when the camera moves", change: (b) => look(b, 1), recorded: 0 },
    {
      what: "nothing when the selection and hover change",
      change: (b) => {
        b.setSelectionBoxes([BOX]);
        b.setHoverBoxes([BOX]);
      },
      recorded: 0,
    },
    {
      what: "only a chunk whose bricks change",
      change: (b) => b.setChunk(1, chunk(1, 2)),
      recorded: 1,
    },
    {
      what: "every chunk when a new stud turn grows the table their rows read",
      change: (b) => b.setChunk(1, chunk(1, 1, RED, 1)),
      recorded: CHUNKS,
    },
    {
      what: "every chunk when colours are added",
      change: (b) => b.setColors(COLORS, new Map()),
      recorded: CHUNKS,
    },
    {
      what: "every chunk whose detail level changes",
      change: (b) => b.forceTier("far"),
      recorded: CHUNKS,
    },
  ])("$what", async ({ change, recorded }) => {
    const { gpu, backend, frame } = await street(DEFAULT_LOOK);
    change(backend);
    frame();
    expect(gpu.bundlesRecorded).toBe(recorded);
  });
});

it.each<{
  readonly what: string;
  readonly change: (backend: ThreeSceneBackend) => void;
  readonly written: number;
}>([
  {
    what: "only the shared camera data when the camera moves",
    change: (b) => look(b, 1),
    written: 1,
  },
  {
    what: "every chunk's new place when the scene is placed around a new origin",
    change: (b) => look(b, -NEXT_ORIGIN_CHUNKS * CHUNK_LDU, 0),
    written: 1 + CHUNKS * PART_AND_STUD_ROWS,
  },
  {
    what: "the stud size of every stud row when the canvas is resized",
    change: (b) => b.resize(640, 480),
    written: CHUNKS,
  },
])("replays the chunks it has, sending $what", async ({ change, written }) => {
  const { gpu, backend, frame } = await street(DEFAULT_LOOK);
  backend.forceTier("near");
  frame();
  change(backend);
  frame();
  expect(gpu.replayedBuffersWritten()).toBe(written);
  expect(gpu.bundlesRecorded).toBe(0);
});

it("counts the same draws and triangles for a replayed frame as for the frame that recorded it, with and without shadows", async () => {
  const { backend, frame } = await street(PLAIN_LOOK);
  const bothFrames = (): ReadonlyArray<unknown> => {
    backend.setColors(COLORS, new Map());
    const recording = counted(frame());
    look(backend, 1);
    const replaying = counted(frame());
    look(backend, 0);
    return [recording, replaying];
  };
  const [recorded, replayed] = bothFrames();
  expect(replayed).toEqual(recorded);
  backend.setShadows(true);
  frame();
  backend.setShadows(false);
  frame();
  const [recordedAfter, replayedAfter] = bothFrames();
  expect([recordedAfter, replayedAfter]).toEqual([recorded, recorded]);
});

it("never replays a chunk through buffers its edits let go of", async () => {
  const { backend, frame } = await street(PLAIN_LOOK);
  backend.setShadows(true);
  for (let edit = 1; edit < KEPT_GENERATIONS * CHUNKS; edit++) {
    backend.setChunk(edit % CHUNKS, chunk(edit % CHUNKS, edit));
    frame();
    look(backend, edit);
    frame();
  }
  backend.deleteChunk(0);
  frame();
  backend.setPartMeshes([{ index: 0, level: "detailed", part: part("a") }]);
  frame();
  backend.setChunk(0, chunk(0, 1));
  expect(frame().drawCalls).toBeGreaterThan(0);
});
