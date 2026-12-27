import { MeshStandardNodeMaterial, NodeMaterial } from "three/webgpu";
import { afterEach, expect, it, vi } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import { PERSPECTIVE_VIEW, type ChunkInstances, type ChunkTier } from "../scene-backend.ts";
import { countedBackend } from "./counting-gpu.test-support.ts";
import { frameStats } from "./drawn-frame.test-support.ts";
import { part } from "./part-asset.test-support.ts";

const LOOK = {
  plastic: true,
  gtao: false,
  outlines: true,
  bevel: true,
  shadows: true,
  oit: false,
} as const;
const BRICK_LDU = 20;
const EYE_LDU = 400;
const UPRIGHT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

const STUD = {
  mesh: {
    positions: Float32Array.of(0, 0, 0, BRICK_LDU, 0, 0, 0, BRICK_LDU, 0),
    normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    indices: Uint32Array.of(0, 1, 2),
  },
};

const STUDDED_BRICK: ChunkInstances = {
  originX: 0,
  originZ: 0,
  count: 1,
  partIndex: Uint16Array.of(0),
  colorIndex: Uint16Array.of(0),
  matrices: Float32Array.from(UPRIGHT),
  studs: {
    count: 1,
    primitiveIndex: Uint8Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.from(UPRIGHT),
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("builds the part shader and the stud shader once, for near parts, far parts and both levels of a train", async () => {
  const { backend } = await countedBackend(LOOK);
  backend.setPalette({
    detailed: { parts: [part("brick", BRICK_LDU)], studPrimitives: [STUD] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map(),
  });
  backend.setFarStuds([STUD]);
  backend.setPartMeshes([{ index: 0, level: "far", part: part("brick", BRICK_LDU) }]);
  backend.setChunk(0, STUDDED_BRICK);
  backend.setVehicle(0, STUDDED_BRICK);
  backend.setVehiclePose(0, BRICK_LDU * 2, 0, 0, 0);
  backend.setView(Float64Array.of(0, EYE_LDU, EYE_LDU, 0, 0, 0, PERSPECTIVE_VIEW));
  const build = vi.spyOn(NodeMaterial.prototype, "build");
  const builtAt = (tier: ChunkTier) => {
    build.mockClear();
    backend.forceTier(tier);
    backend.renderFrame(frameStats());
    return build.mock.contexts.filter((material) => material instanceof MeshStandardNodeMaterial)
      .length;
  };

  expect([builtAt("near"), builtAt("mid"), builtAt("far")]).toEqual([2, 0, 0]);
});
