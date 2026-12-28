import { CHUNK_LDU } from "@brr/math";
import { Material, Mesh } from "three/webgpu";
import { afterEach, expect, it, vi } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import { PERSPECTIVE_VIEW, type ChunkInstances } from "../scene-backend.ts";
import { countedBackend, LARGEST_TEXTURE_PX, type GpuFrame } from "./counting-gpu.test-support.ts";
import { frameStats } from "./drawn-frame.test-support.ts";
import { part } from "./part-asset.test-support.ts";
import type { ThreeSceneBackend } from "./three-scene-backend.ts";

const LOOK = {
  plastic: true,
  gtao: false,
  outlines: true,
  bevel: true,
  shadows: true,
  oit: false,
} as const;
const BRICK_LDU = 20;
const EYE_HEIGHT_LDU = 3_000;
const PLAN_HALF_HEIGHT_LDU = 800;
const TOWN_CENTRE_LDU = 600;
const PARKED_TRAINS_AT_X = [0, 200, 400];

function brick(originX: number, originZ: number): ChunkInstances {
  return {
    originX,
    originZ,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function buildTown(backend: ThreeSceneBackend): void {
  backend.setPalette({
    detailed: { parts: [part("brick", BRICK_LDU)], studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map(),
  });
  backend.setChunk(0, brick(0, 0));
  backend.setChunk(1, brick(CHUNK_LDU, 0));
  PARKED_TRAINS_AT_X.forEach((x, vehicle) => {
    backend.setVehicle(vehicle, brick(0, 0));
    backend.setVehiclePose(vehicle, x, 0, BRICK_LDU, 0);
  });
}

function showTown(backend: ThreeSceneBackend, halfHeight: number): void {
  const x = TOWN_CENTRE_LDU;
  const z = TOWN_CENTRE_LDU;
  backend.setView(Float64Array.of(x, EYE_HEIGHT_LDU, z + 1, x, 0, z, halfHeight));
}

function builtIn({ shaderModules, pipelines, bindGroups }: GpuFrame): Omit<GpuFrame, "draws"> {
  return { shaderModules, pipelines, bindGroups };
}

const NOTHING_BUILT = { shaderModules: 0, pipelines: 0, bindGroups: 0 };

afterEach(() => {
  vi.unstubAllGlobals();
});

it("switches between the 3D view and the 2D plan without building anything on the graphics device, once each has been drawn", async () => {
  const { backend, taken } = await countedBackend(LOOK);
  buildTown(backend);
  const switchTo = (halfHeight: number) => {
    showTown(backend, halfHeight);
    taken();
    backend.renderFrame(frameStats());
    return builtIn(taken());
  };
  switchTo(PERSPECTIVE_VIEW);
  switchTo(PLAN_HALF_HEIGHT_LDU);

  expect([
    switchTo(PERSPECTIVE_VIEW),
    switchTo(PLAN_HALF_HEIGHT_LDU),
    switchTo(PERSPECTIVE_VIEW),
  ]).toEqual([NOTHING_BUILT, NOTHING_BUILT, NOTHING_BUILT]);
});

function materialVersions(backend: ThreeSceneBackend): ReadonlyArray<string> {
  const versions = new Set<string>();
  backend["scene"].traverse((object) => {
    if (object instanceof Mesh && object.material instanceof Material) {
      versions.add(`${object.material.type} ${object.material.id}: ${object.material.version}`);
    }
  });
  return [...versions];
}

it("switches views without marking a material changed, which has three work out every draw that uses it again", async () => {
  const { backend } = await countedBackend(LOOK);
  buildTown(backend);
  const versionsIn = (halfHeight: number) => {
    showTown(backend, halfHeight);
    backend.renderFrame(frameStats());
    return materialVersions(backend);
  };
  const switchBothWays = () => [PERSPECTIVE_VIEW, PLAN_HALF_HEIGHT_LDU].map(versionsIn);
  switchBothWays();
  const drawnBefore = switchBothWays();

  expect(switchBothWays()).toEqual(drawnBefore);
});

interface ShadowSwitchTown {
  readonly settled: GpuFrame;
  switchShadows(on: boolean): GpuFrame;
}

async function townOpenedWithShadows(on: boolean): Promise<ShadowSwitchTown> {
  const { backend, taken } = await countedBackend(LOOK);
  backend.setShadows(on);
  buildTown(backend);
  showTown(backend, PERSPECTIVE_VIEW);
  const drawn = () => {
    taken();
    backend.renderFrame(frameStats());
    return taken();
  };
  drawn();
  return {
    settled: drawn(),
    switchShadows: (shown) => {
      backend.setShadows(shown);
      return drawn();
    },
  };
}

it("turns shadows off and on again without building anything on the graphics device or drawing the shadow map again", async () => {
  const { settled, switchShadows } = await townOpenedWithShadows(true);

  expect([switchShadows(false), switchShadows(true)]).toEqual([settled, settled]);
});

it("builds only the shadow map's own draws the first time shadows are turned on in a session that opened with them off", async () => {
  const { settled, switchShadows } = await townOpenedWithShadows(false);

  const first = switchShadows(true);
  const shadowMapDraws = first.draws - settled.draws;

  expect(shadowMapDraws).toBeGreaterThan(0);
  expect(first.bindGroups).toBeLessThanOrEqual(shadowMapDraws);
});

it("saves a double-size picture as large as the graphics card's textures allow, never larger, and at double size when it fits", async () => {
  class Picture {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    getContext = () => ({ drawImage: () => undefined });
  }
  const saved = async (pixelRatio: number) => {
    const { backend, largestTexturePx } = await countedBackend(LOOK, null, pixelRatio);
    vi.stubGlobal("OffscreenCanvas", Picture);
    buildTown(backend);
    showTown(backend, 0);
    const { canvas, pixelsPerCssPx } = backend.capturePicture(2);
    return {
      width: canvas.width,
      height: canvas.height,
      pixelsPerCssPx,
      texturesFit: largestTexturePx() <= LARGEST_TEXTURE_PX,
    };
  };

  expect([await saved(2), await saved(8)]).toEqual([
    { width: 2_560, height: 1_920, pixelsPerCssPx: 4, texturesFit: true },
    { width: 8_192, height: 6_144, pixelsPerCssPx: 12.8, texturesFit: true },
  ]);
});

it("redraws the shadows a pan left behind before it saves a picture", async () => {
  class Picture {
    getContext = () => ({ drawImage: () => undefined });
  }
  const { backend } = await countedBackend(LOOK);
  vi.stubGlobal("OffscreenCanvas", Picture);
  buildTown(backend);
  backend.setFarStuds([]);
  showTown(backend, PERSPECTIVE_VIEW);
  backend.renderFrame(frameStats());
  backend.renderFrame(frameStats());
  const x = TOWN_CENTRE_LDU + CHUNK_LDU;
  const z = TOWN_CENTRE_LDU;
  backend.setView(Float64Array.of(x, EYE_HEIGHT_LDU, z + 1, x, 0, z, PERSPECTIVE_VIEW));
  backend.forceTier("near");
  backend.renderFrame(frameStats());
  backend.renderFrame(frameStats());
  const owed = backend["restShadowsStale"];

  backend.capturePicture(1);

  expect({ owed, after: backend["restShadowsStale"] }).toEqual({ owed: true, after: false });
});
