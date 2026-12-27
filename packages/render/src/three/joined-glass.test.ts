import { CHUNK_LDU } from "@brr/math";
import type { MeshArrays, PartAsset } from "@brr/catalog";
import {
  BoxGeometry,
  Matrix4,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  Vector3,
  type Mesh,
} from "three/webgpu";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import { PERSPECTIVE_VIEW, type ChunkInstances } from "../scene-backend.ts";
import { countedBackend } from "./counting-gpu.test-support.ts";
import { frameStats } from "./drawn-frame.test-support.ts";
import { MATRIX4_FLOATS } from "./instance-page.ts";
import { JoinedGlass } from "./joined-glass.ts";
import { RowShapes } from "./merged-rows.ts";
import { MirroredGeometries } from "./mirrored-geometry.ts";
import { part } from "./part-asset.test-support.ts";
import { studdedBodyGeometry } from "./part-geometry.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import type { ThreeSceneBackend } from "./three-scene-backend.ts";
import { TransparentInstanceOrder } from "./transparent-instance-order.ts";

const LOOK = {
  plastic: true,
  gtao: false,
  outlines: true,
  bevel: true,
  shadows: true,
  oit: false,
} as const;
const CLEAR = 1;
const PART_LDU = 20;
const PLAN_HALF_HEIGHT_LDU = 400;
const FRAMES_TO_SETTLE = 6;
const BETWEEN_TWO_CHUNKS_LDU = 3_400;
const PAST_THE_SECOND_CHUNK_LDU = 8_500;
const HIGH_UP_LDU = 12_000;
const LOW_DOWN_LDU = 600;
const REST_MS = 1_000;
const RESTS_TO_NEAR = 4;

interface Placed {
  readonly shape: number;
  readonly x?: number;
  readonly z?: number;
}

const HEAVY_TRIANGLES = 600;

function heavyPart(id: string): PartAsset {
  const corners = Array.from({ length: HEAVY_TRIANGLES * 3 }, (_, corner) => corner);
  const [group] = part(id, PART_LDU).mesh.groups;
  if (!group) throw new Error("the part has no faces");
  return {
    ...part(id, PART_LDU),
    mesh: {
      positions: Float32Array.from(corners.flatMap((c) => [c % 20, (c * 7) % 20, (c * 3) % 20])),
      normals: Float32Array.from(corners.flatMap(() => [0, 0, 1])),
      groups: [{ ...group, indices: Uint32Array.from(corners) }],
    },
  };
}

function wallPart(id: string): PartAsset {
  const wall = part(id, 40);
  return {
    ...wall,
    boundsMax: [0, 40, 40],
    mesh: {
      ...wall.mesh,
      positions: Float32Array.of(0, 0, 0, 0, 0, 40, 0, 40, 0),
      normals: Float32Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0),
    },
  };
}

const FOUR_IN_A_ROW: ReadonlyArray<Placed> = [
  { shape: 0, z: 0 },
  { shape: 1, z: 40 },
  { shape: 0, z: 80 },
  { shape: 1, z: 120 },
];

function clear(
  placed: ReadonlyArray<Placed>,
  chunk: Partial<Pick<ChunkInstances, "originX" | "originZ" | "voxelized">> = {},
): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: placed.length,
    partIndex: Uint16Array.from(placed, ({ shape }) => shape),
    colorIndex: new Uint16Array(placed.length).fill(CLEAR),
    matrices: Float32Array.from(
      placed.flatMap(({ x = 0, z = 0 }) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, z]),
    ),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
    ...chunk,
  };
}

async function backendWith(parts: ReadonlyArray<PartAsset>) {
  const counted = await countedBackend(LOOK);
  const { backend } = counted;
  backend.setPalette({
    detailed: { parts, studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0, 0, 200, 0), Uint8Array.of(255, 128)),
    ldrawColors: new Map(),
  });
  backend.setFarStuds([]);
  return counted;
}

function settle(backend: ThreeSceneBackend): void {
  for (let frame = 0; frame < FRAMES_TO_SETTLE; frame++) backend.renderFrame(frameStats());
}

function drawnAs(group: { readonly children: ReadonlyArray<object> }): string[] {
  return (group.children as ReadonlyArray<Mesh>)
    .filter(({ visible }) => visible)
    .map((mesh) => (mesh instanceof ColorIndexedMesh ? `row of ${mesh.count}` : "joined"));
}

function chunkDrawnAs(backend: ThreeSceneBackend, key: number): string[] {
  const record = backend["chunks"].get(key);
  if (!record) throw new Error(`no chunk ${key}`);
  return drawnAs(record.group);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a chunk's see-through parts joined in one mesh", () => {
  it("leave nothing behind on the graphics device when the chunk is edited again and again", async () => {
    const { backend, heldBuffers } = await backendWith([part("a", 20), part("b", 30)]);
    backend.setView(Float64Array.of(100, 800, 1_500, 100, 0, 0, PERSPECTIVE_VIEW));
    const edit = (count: number): number => {
      backend.setChunk(1, clear(FOUR_IN_A_ROW.slice(0, count)));
      settle(backend);
      return heldBuffers();
    };
    const held = Array.from({ length: 12 }, (_, i) => edit(3 + (i % 2)));

    expect(chunkDrawnAs(backend, 1)).toEqual(["joined"]);
    expect(held.slice(-2)).toEqual(held.slice(2, 4));
  });

  it("take in the parts that a zoomed-out view drew as blocks, once the view is near again", async () => {
    const { backend } = await backendWith([part("a", 20), part("b", 30), part("c", 25)]);
    backend.setView(Float64Array.of(100, 800, 1_500, 100, 0, 0, PERSPECTIVE_VIEW));
    const held = [...FOUR_IN_A_ROW, { shape: 2, z: 160 }];
    const seenAt = (tier: "mid" | "far"): string[] => {
      backend.forceTier(tier);
      settle(backend);
      return chunkDrawnAs(backend, 1);
    };
    backend.forceTier("far");
    backend.setChunk(1, clear(held, { voxelized: Uint8Array.of(0, 0, 0, 0, 1) }));

    expect({ far: seenAt("far"), mid: seenAt("mid"), waits: backend.needsFrame() }).toEqual({
      far: ["joined"],
      mid: ["joined"],
      waits: false,
    });
  });

  it("take in a mesh that arrived for the level the view goes to", async () => {
    const { backend } = await backendWith([part("a", 20), part("b", 30), part("c", 25)]);
    const lookFrom = (height: number) => {
      backend.setView(Float64Array.of(20, height, 81, 20, 0, 80, PERSPECTIVE_VIEW));
      for (let rest = 0; rest < RESTS_TO_NEAR; rest++) {
        settle(backend);
        vi.advanceTimersByTime(REST_MS);
      }
      const record = backend["chunks"].get(1);
      if (!record) throw new Error("the chunk is gone");
      return {
        drawn: drawnAs(record.group),
        glassCorners: record.glass.map(({ mesh }) => mesh.geometry.index?.count),
      };
    };
    const glass = [
      { shape: 0, z: 0 },
      { shape: 1, z: 40 },
      { shape: 2, z: 80 },
    ];
    const solid = [
      { shape: 1, z: 160 },
      { shape: 2, z: 200 },
    ];
    const chunk = clear([...glass, ...solid], { voxelized: Uint8Array.of(1, 0, 0, 0, 0) });
    chunk.colorIndex.fill(0, glass.length);
    backend.setPartMeshes([{ index: 0, level: "far", part: part("block", 10) }]);
    backend.setChunk(1, chunk);
    const high = lookFrom(HIGH_UP_LDU);
    backend.setPartMeshes([{ index: 0, level: "detailed", part: heavyPart("a") }]);
    const low = lookFrom(LOW_DOWN_LDU);

    expect({ high, low, waits: backend.needsFrame() }).toEqual({
      high: { drawn: ["joined", "joined"], glassCorners: [2 * 3] },
      low: { drawn: ["joined", "joined"], glassCorners: [3 * HEAVY_TRIANGLES + 2 * 3] },
      waits: false,
    });
  });

  it.each([
    { left: "drawn as blocks", voxelized: 1, leftBehind: [] },
    { left: "still drawn part by part", voxelized: 0, leftBehind: ["row of 128", "row of 128"] },
  ])(
    "make room for the chunk the camera flies to when the one it left is $left",
    async ({ voxelized, leftBehind }) => {
      const { backend } = await backendWith([heavyPart("a"), heavyPart("b")]);
      const crowd = Array.from({ length: 256 }, (_, i) => ({
        shape: i % 2,
        x: (i % 16) * 40,
        z: Math.floor(i / 16) * 40,
      }));
      const chunkAt = (originZ: number) =>
        clear(crowd, { originZ, voxelized: new Uint8Array(crowd.length).fill(voxelized) });
      const lookFrom = (eyeZ: number): void => {
        backend.setView(Float64Array.of(320, 900, eyeZ, 320, 0, eyeZ - 900, PERSPECTIVE_VIEW));
        settle(backend);
      };
      const seenFrom = (eyeZ: number) => {
        lookFrom(eyeZ);
        return { left: chunkDrawnAs(backend, 1), reached: chunkDrawnAs(backend, 2) };
      };
      lookFrom(BETWEEN_TWO_CHUNKS_LDU);
      backend.setChunk(1, chunkAt(0));
      backend.setChunk(2, chunkAt(10 * CHUNK_LDU));

      expect({
        between: seenFrom(BETWEEN_TWO_CHUNKS_LDU),
        flown: seenFrom(PAST_THE_SECOND_CHUNK_LDU),
        waits: backend.needsFrame(),
      }).toEqual({
        between: { left: ["joined"], reached: ["row of 128", "row of 128"] },
        flown: { left: leftBehind, reached: ["joined"] },
        waits: false,
      });
    },
    60_000,
  );

  it("are drawn after what stands behind them in the next chunk, though a wall of them reaches farther off than it", async () => {
    const { backend } = await backendWith([wallPart("a"), wallPart("b")]);
    const wall = Array.from({ length: 16 }, (_, i) => ({ shape: i % 2, x: 630, z: i * 40 }));
    backend.setChunk(1, clear(wall));
    backend.setChunk(2, clear([{ shape: 0, x: 20, z: 100 }], { originX: CHUNK_LDU }));
    const lookPastTheWall = (eyeX: number): void => {
      backend.setView(Float64Array.of(eyeX, 20, -375, 660, 20, 120, PERSPECTIVE_VIEW));
      settle(backend);
    };
    lookPastTheWall(380);
    const drawn: string[] = [];
    for (const [key, { group }] of backend["chunks"]) {
      for (const mesh of group.children) {
        vi.spyOn(mesh, "onBeforeRender").mockImplementation(() => {
          drawn.push(`chunk ${key}`);
        });
      }
    }
    lookPastTheWall(381);

    expect(chunkDrawnAs(backend, 1)).toEqual(["joined"]);
    expect(drawn.slice(0, 2)).toEqual(["chunk 2", "chunk 1"]);
  });
});

it("joins the see-through parts of a vehicle that is placed or changed while the 2D plan is up", async () => {
  const { backend } = await backendWith([part("a", 20), part("b", 30)]);
  const parked = (): string[] => {
    backend.setVehicle(1, clear(FOUR_IN_A_ROW));
    backend.setVehiclePose(1, 0, 0, 0, 0);
    settle(backend);
    const record = backend["vehicles"].get(1);
    if (!record) throw new Error("the vehicle isn't placed");
    return drawnAs(record.body.group);
  };
  backend.setView(Float64Array.of(0, 3_000, 1, 0, 0, 0, PLAN_HALF_HEIGHT_LDU));

  expect({ placed: parked(), changed: parked(), waits: backend.needsFrame() }).toEqual({
    placed: ["joined"],
    changed: ["joined"],
    waits: false,
  });
});

const PLATE_STUD_LDU = 4;
const STUD_PITCH_LDU = 20;
const STUD_SIDE_LDU = 12;
const PLATE_HEIGHT_LDU = 8;

function boxMesh(size: readonly [number, number, number], low: readonly number[]): MeshArrays {
  const [width, height, depth] = size;
  const box = new BoxGeometry(width, height, depth);
  const [x = 0, y = 0, z = 0] = low;
  box.translate(x + width / 2, y + height / 2, z + depth / 2);
  return {
    positions: Float32Array.from(box.getAttribute("position").array),
    normals: Float32Array.from(box.getAttribute("normal").array),
    indices: Uint32Array.from(box.index?.array ?? []),
  };
}

function clearPlate(id: string, studsAlong: number, studsAcross: number): PartAsset {
  const size = [
    studsAlong * STUD_PITCH_LDU,
    PLATE_HEIGHT_LDU,
    studsAcross * STUD_PITCH_LDU,
  ] as const;
  const { positions, normals, indices } = boxMesh(size, [0, 0, 0]);
  const plate = part(id, PART_LDU);
  const [group] = plate.mesh.groups;
  if (!group) throw new Error("the part has no faces");
  const studs = studsAlong * studsAcross;
  return {
    ...plate,
    mesh: { positions, normals, groups: [{ ...group, indices }] },
    studPrimitiveIndex: new Uint8Array(studs),
    studColors: new Uint32Array(studs).fill(group.ldrawColor),
    studMatrices: Float32Array.from(
      Array.from({ length: studs }, (_, stud) => {
        const x = (stud % studsAlong) * STUD_PITCH_LDU;
        const z = Math.floor(stud / studsAlong) * STUD_PITCH_LDU;
        return [1, 0, 0, x, 0, 1, 0, PLATE_HEIGHT_LDU, 0, 0, 1, z];
      }).flat(),
    ),
  };
}

const seeThrough = new MeshStandardNodeMaterial({ transparent: true, opacity: 0.5 });

it.each([{ facing: "as built" }, { facing: "mirrored" }])(
  "draws a studded plate over the one its studs hold, though they reach into it, for parts $facing",
  ({ facing }) => {
    const mirror = facing === "mirrored" ? -1 : 1;
    const mirrored = new MirroredGeometries();
    const stud = boxMesh([STUD_SIDE_LDU, PLATE_STUD_LDU, STUD_SIDE_LDU], [4, 0, 4]);
    const placedPlate = (plate: PartAsset, at: readonly [number, number, number]) => {
      const built = studdedBodyGeometry(plate, [stud]);
      if (!built) throw new Error("the plate has no body");
      const [x, y, z] = at;
      const matrices = new Float32Array(MATRIX4_FLOATS);
      new Matrix4()
        .makeTranslation(x * mirror, y, z)
        .scale(new Vector3(mirror, 1, 1))
        .toArray(matrices);
      const order = new TransparentInstanceOrder(1, false);
      order.bind(matrices, undefined, new Uint32Array(1), 0, 1);
      const geometry = mirror < 0 ? mirrored.of(built) : built;
      const row = new ColorIndexedMesh(geometry, seeThrough, 1, order.colorIndices);
      row.transparentOrder = order;
      return row;
    };
    const upper = placedPlate(clearPlate("upper", 3, 2), [20, PLATE_HEIGHT_LDU, 20]);
    const lower = placedPlate(clearPlate("lower", 3, 2), [60, 0, 0]);
    const { mesh } = new JoinedGlass([upper, lower], new RowShapes(), () => seeThrough, 0);
    const camera = new PerspectiveCamera(40, 1, 10, 100_000);
    camera.position.set(421 * mirror, 265, 354);
    camera.updateMatrixWorld();
    mesh.sortFor(camera);
    const { index } = mesh.geometry;
    const lastDrawn = index?.getX(index.count - 1) ?? 0;

    expect(mesh.geometry.getAttribute("position").getY(lastDrawn)).toBeGreaterThanOrEqual(
      2 * PLATE_HEIGHT_LDU,
    );
  },
);
