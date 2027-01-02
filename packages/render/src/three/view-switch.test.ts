import type { StudPrimitiveAsset } from "@brr/catalog";
import { CHUNK_LDU } from "@brr/math";
import { Material, Mesh } from "three/webgpu";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { plasticColors } from "../palette-colors.test-support.ts";
import type { PlanInstances, PlanSprite } from "../plan-scene.ts";
import { PERSPECTIVE_VIEW, type ChunkInstances, type EdgeMarker } from "../scene-backend.ts";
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
const PLATE_LDU = 8;
const RAISED_DECK_LDU = 96;
const UPRIGHT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const FRAME_MS = 16;
const STUD: StudPrimitiveAsset = {
  mesh: {
    positions: Float32Array.of(-6, 0, -6, 6, 4, -6, 0, 0, 6),
    normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
    indices: Uint32Array.of(0, 1, 2),
  },
};
const EYE_HEIGHT_LDU = 3_000;
const MID_TIER_EYE_HEIGHT_LDU = 2_000;
const CLOSE_EYE_HEIGHT_LDU = 300;
const PLAN_HALF_HEIGHT_LDU = 800;
const TOWN_CENTRE_LDU = 600;
const PARKED_TRAINS_AT_X = [0, 200, 400];
const PARKED_TRAINS_MIDDLE_LDU = 200;
const CLOSE_HALF_HEIGHT_LDU = 60;
const DETAILED_CARS_HALF_HEIGHT_LDU = 350;
const WHOLE_TOWN_HALF_HEIGHT_LDU = 3_200;
const LONG_REST_FRAMES = 400;
const INTERRUPTED_EVERY_FRAMES = 35;
const MOVED_EVERY_FRAMES = 5;
const MOST_SHADERS_OF_ONE_MATERIAL = 4;
const TOWN_SPRITE = 0;
const TOWN_GLYPH: PlanSprite = {
  glyph: {
    pixelsPerStud: 8,
    samplesPerPixelSide: 4,
    originX: 0,
    originZ: 0,
    width: 1,
    depth: 1,
    topLdu: 0,
    colors: Uint32Array.of(0),
    coverage: Uint8Array.of(16),
    colorIndex: Uint16Array.of(0),
    blendIndex: Uint16Array.of(0),
    blendShare: Uint8Array.of(0),
    drops: Uint16Array.of(0),
    loopStarts: new Uint32Array(1),
    vertices: new Uint16Array(0),
  },
  inheritedColor: 0,
  shiftX: 0,
  shiftY: 0,
  shiftZ: 0,
};

const OPEN_JOIN: EdgeMarker = {
  box: { minX: 0, maxX: 40, minY: 0, maxY: 8, minZ: 0, maxZ: 40 },
  kind: "open",
};

function brickOnPlate(originX: number, originZ: number): ChunkInstances {
  return {
    originX,
    originZ,
    count: 2,
    partIndex: Uint16Array.of(0, 1),
    colorIndex: new Uint16Array(2),
    matrices: Float32Array.of(...UPRIGHT, ...UPRIGHT),
    studs: {
      count: 0,
      primitiveIndex: new Uint8Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
    },
  };
}

function studdedBrickOnPlate(originX: number, originZ: number): ChunkInstances {
  const bare = brickOnPlate(originX, originZ);
  return {
    ...bare,
    studs: {
      count: 1,
      primitiveIndex: new Uint8Array(1),
      colorIndex: new Uint16Array(1),
      matrices: Float32Array.from(UPRIGHT),
    },
  };
}

function buildTown(backend: ThreeSceneBackend, chunk = studdedBrickOnPlate): void {
  backend.setPalette({
    detailed: {
      parts: [part("brick", BRICK_LDU), part("plate", PLATE_LDU)],
      studPrimitives: [STUD],
    },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map([[0, { srgb: 0xc80000, alpha: 255 }]]),
  });
  backend.setChunk(0, chunk(0, 0));
  backend.setChunk(1, chunk(CHUNK_LDU, 0));
  PARKED_TRAINS_AT_X.forEach((x, vehicle) => {
    backend.setVehicle(vehicle, brickOnPlate(0, 0));
    backend.setVehiclePose(vehicle, x, 0, BRICK_LDU, 0);
  });
}

function placed(originX: number): PlanInstances {
  return {
    originX,
    originZ: 0,
    count: 1,
    sprite: Uint32Array.of(TOWN_SPRITE),
    pose: Float32Array.of(10, 10, 8, 0),
    rest: Float32Array.of(0),
    owner: Uint32Array.of(0),
    partStarts: Uint32Array.of(0, 0),
    parts: new Uint32Array(0),
  };
}

function layTownPlan(backend: ThreeSceneBackend): void {
  backend.plan.setSprite(TOWN_SPRITE, TOWN_GLYPH);
  backend.plan.setPlacements(TOWN_SPRITE, placed(0));
  backend.plan.setPartLines(0, {
    topY: 8,
    bottomY: 0,
    outline: Float32Array.of(0, 0, 20, 0),
    centre: Float32Array.of(0, 5, 20, 5),
    deck: new Float32Array(0),
    deckEdges: new Float32Array(0),
  });
  backend.plan.setPartLines(1, {
    topY: RAISED_DECK_LDU + PLATE_LDU,
    bottomY: RAISED_DECK_LDU,
    outline: new Float32Array(0),
    centre: Float32Array.of(0, 0, 20, 0),
    deck: Float32Array.of(0, 0, 20, 0, 20, 5),
    deckEdges: Float32Array.of(0, 0, 20, 0),
  });
  backend.plan.setTrackLevels(Float64Array.of(RAISED_DECK_LDU));
}

function lookFrom(backend: ThreeSceneBackend, at: number, atY: number, halfHeight: number): void {
  backend.setView(Float64Array.of(at, EYE_HEIGHT_LDU, at + 1, at, atY, at, halfHeight));
}

function showTown(backend: ThreeSceneBackend, halfHeight: number): void {
  lookFrom(backend, TOWN_CENTRE_LDU, 0, halfHeight);
}

function zoomInOnStud(backend: ThreeSceneBackend): void {
  lookFrom(backend, 0, 0, CLOSE_HALF_HEIGHT_LDU);
}

function lookDownOnTheTrains(
  backend: ThreeSceneBackend,
  eyeHeight: number,
  halfHeight = PERSPECTIVE_VIEW,
): void {
  const x = PARKED_TRAINS_MIDDLE_LDU;
  const z = BRICK_LDU;
  backend.setView(Float64Array.of(x, eyeHeight, z + 1, x, 0, z, halfHeight));
}

function lookAtTheSky(backend: ThreeSceneBackend): void {
  lookFrom(backend, TOWN_CENTRE_LDU, 2 * EYE_HEIGHT_LDU, PERSPECTIVE_VIEW);
}

function builtIn({ shaderModules, pipelines, bindGroups }: GpuFrame): Omit<GpuFrame, "draws"> {
  return { shaderModules, pipelines, bindGroups };
}

const NOTHING_BUILT = { shaderModules: 0, pipelines: 0, bindGroups: 0 };

let clockMs = 0;

beforeEach(() => {
  clockMs = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clockMs);
});

afterEach(() => {
  vi.restoreAllMocks();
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

class ContrastObserver {
  observe(): void {}
  disconnect(): void {}
}

function passFrame(backend: ThreeSceneBackend): { drawn: boolean } {
  clockMs += FRAME_MS;
  const drawn = backend.needsFrame();
  if (drawn) backend.renderFrame(frameStats());
  else backend.prepareAtRest();
  return { drawn };
}

function restIn3d(backend: ThreeSceneBackend): void {
  showTown(backend, PERSPECTIVE_VIEW);
  for (let frame = 0; frame < LONG_REST_FRAMES; frame++) passFrame(backend);
}

function frameOf(backend: ThreeSceneBackend, taken: () => GpuFrame): GpuFrame {
  taken();
  backend.renderFrame(frameStats());
  return taken();
}

function planBuildsIn(backend: ThreeSceneBackend, taken: () => GpuFrame, halfHeight: number) {
  showTown(backend, halfHeight);
  return builtIn(frameOf(backend, taken));
}

function restFrame(backend: ThreeSceneBackend, taken: () => GpuFrame): GpuFrame {
  const { drawn } = passFrame(backend);
  const work = taken();
  return drawn ? { ...NOTHING_BUILT, draws: 0 } : work;
}

function restFramesIn3d(backend: ThreeSceneBackend, taken: () => GpuFrame): GpuFrame[] {
  showTown(backend, PERSPECTIVE_VIEW);
  taken();
  return Array.from({ length: LONG_REST_FRAMES }, () => restFrame(backend, taken));
}

function drawsIn(frames: ReadonlyArray<GpuFrame>): number {
  return frames.reduce((total, { draws }) => total + draws, 0);
}

function removeTrains(backend: ThreeSceneBackend): void {
  PARKED_TRAINS_AT_X.forEach((_, vehicle) => {
    backend.deleteVehicle(vehicle);
  });
}

async function zoomedInAfterARest(chunk: typeof brickOnPlate): Promise<GpuFrame> {
  const { backend, taken } = await countedBackend(LOOK);
  buildTown(backend, chunk);
  layTownPlan(backend);
  restIn3d(backend);
  zoomInOnStud(backend);
  return frameOf(backend, taken);
}

async function copyOntoTheCanvas() {
  const { backend, taken } = await countedBackend(LOOK);
  restIn3d(backend);
  return planBuildsIn(backend, taken, WHOLE_TOWN_HALF_HEIGHT_LDU);
}

describe("while the 3D view rests", () => {
  it("builds the 2D plan ahead, so its first frame builds no more than an empty world's does", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    layTownPlan(backend);
    restIn3d(backend);

    expect(planBuildsIn(backend, taken, WHOLE_TOWN_HALF_HEIGHT_LDU)).toEqual(
      await copyOntoTheCanvas(),
    );
  });

  it("builds what the 2D plan's studs need too, so a first frame zoomed in on them builds no more shaders than one of a town without studs", async () => {
    const studded = await zoomedInAfterARest(studdedBrickOnPlate);
    const bare = await zoomedInAfterARest(brickOnPlate);

    expect({
      studsDrawn: studded.draws > bare.draws,
      shadersForStuds: studded.shaderModules - bare.shaderModules,
    }).toEqual({ studsDrawn: true, shadersForStuds: 0 });
  });

  it("builds the plan's draws of a car again once a closer look has given the car its detailed mesh", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend, brickOnPlate);
    backend.setFarStuds([STUD]);
    backend.setVehicle(0, studdedBrickOnPlate(0, 0));
    const reports = [MID_TIER_EYE_HEIGHT_LDU, CLOSE_EYE_HEIGHT_LDU].map((eyeHeight) => {
      lookDownOnTheTrains(backend, eyeHeight);
      for (let frame = 0; frame < LONG_REST_FRAMES; frame++) passFrame(backend);
      const stats = frameStats();
      backend.renderFrame(stats);
      return { near: stats.nearChunks, mid: stats.midChunks };
    });
    for (let frame = 0; frame < LONG_REST_FRAMES; frame++) passFrame(backend);

    expect(reports).toEqual([
      { near: 0, mid: 2 },
      { near: 2, mid: 0 },
    ]);
    lookDownOnTheTrains(backend, CLOSE_EYE_HEIGHT_LDU, DETAILED_CARS_HALF_HEIGHT_LDU);
    expect(builtIn(frameOf(backend, taken))).toEqual(await copyOntoTheCanvas());
  });

  it("builds a held part's glyph ahead too", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    layTownPlan(backend);
    backend.setGhost(brickOnPlate(0, 0), TOWN_SPRITE);
    backend.placeGhost(TOWN_CENTRE_LDU, 0, TOWN_CENTRE_LDU, 0);
    restIn3d(backend);

    expect(planBuildsIn(backend, taken, WHOLE_TOWN_HALF_HEIGHT_LDU)).toEqual(
      await copyOntoTheCanvas(),
    );
    expect(backend.plan.drawsHeld()).toBe(true);
  });

  it("draws nothing while a frame that shows a change is owed", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    showTown(backend, PERSPECTIVE_VIEW);
    while (restFrame(backend, taken).draws === 0);
    removeTrains(backend);
    const owed = Array.from({ length: LONG_REST_FRAMES }, () => {
      backend.prepareAtRest();
      return taken();
    });

    expect(drawsIn(owed)).toBe(0);
  });

  it("builds at most one material's shaders in any one frame, and keeps them through an edit that rebuilds the whole plan", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    layTownPlan(backend);
    const shadersPerFrame = () =>
      restFramesIn3d(backend, taken)
        .map(({ shaderModules }) => shaderModules)
        .filter((built) => built > 0);
    const opening = shadersPerFrame();
    layTownPlan(backend);

    expect(opening.length).toBeGreaterThan(3);
    expect(Math.max(...opening)).toBeLessThanOrEqual(MOST_SHADERS_OF_ONE_MATERIAL);
    expect(shadersPerFrame()).toEqual([]);
  });

  it("pauses while a key is pressed or the pointer moves, even when neither draws a frame", async () => {
    const input = Object.assign(new EventTarget(), { MutationObserver: ContrastObserver });
    const { backend, taken } = await countedBackend(LOOK, input);
    buildTown(backend);
    layTownPlan(backend);
    showTown(backend, PERSPECTIVE_VIEW);
    const during = Array.from({ length: LONG_REST_FRAMES }, (_, frame) => {
      if (frame % MOVED_EVERY_FRAMES === 0) {
        input.dispatchEvent(
          new Event(frame % (2 * MOVED_EVERY_FRAMES) ? "keydown" : "pointermove"),
        );
      }
      return restFrame(backend, taken);
    });

    expect({
      during: drawsIn(during),
      after: drawsIn(restFramesIn3d(backend, taken)) > 0,
    }).toEqual({ during: 0, after: true });
  });

  it("waits while the editor holds idle work back, and builds the plan once it lets go", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    layTownPlan(backend);
    let busy = true;
    backend.holdIdleWork(() => busy);
    const held = drawsIn(restFramesIn3d(backend, taken));
    busy = false;

    expect({ held, released: drawsIn(restFramesIn3d(backend, taken)) > 0 }).toEqual({
      held: 0,
      released: true,
    });
  });

  it("builds nothing between the frames of a view that is still moving", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    layTownPlan(backend);
    showTown(backend, PERSPECTIVE_VIEW);
    const between = Array.from({ length: LONG_REST_FRAMES }, (_, frame) => {
      if (frame % MOVED_EVERY_FRAMES === 0) frameOf(backend, taken);
      return restFrame(backend, taken);
    });

    expect(drawsIn(between)).toBe(0);
  });

  it("draws nothing that was deleted before its turn came", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    showTown(backend, PERSPECTIVE_VIEW);
    while (restFrame(backend, taken).draws === 0);
    removeTrains(backend);
    const withoutTrains = await countedBackend(LOOK);
    buildTown(withoutTrains.backend);
    removeTrains(withoutTrains.backend);

    expect(drawsIn(restFramesIn3d(backend, taken))).toBeLessThanOrEqual(
      drawsIn(restFramesIn3d(withoutTrains.backend, withoutTrains.taken)),
    );
  });

  it.each([
    ["the whole town", WHOLE_TOWN_HALF_HEIGHT_LDU],
    ["part of it", PLAN_HALF_HEIGHT_LDU],
  ])(
    "picks up again after a frame interrupts it, and builds what an edit in 3D adds to a plan of %s once the view rests again",
    async (_, halfHeight) => {
      const { backend, taken } = await countedBackend(LOOK);
      buildTown(backend, brickOnPlate);
      layTownPlan(backend);
      showTown(backend, PERSPECTIVE_VIEW);
      for (let frame = 0; frame < LONG_REST_FRAMES; frame++) {
        if (frame % INTERRUPTED_EVERY_FRAMES === 0) backend.renderFrame(frameStats());
        passFrame(backend);
      }
      backend.setVehicle(PARKED_TRAINS_AT_X.length, brickOnPlate(0, 0));
      backend.plan.setPlacements(TOWN_SPRITE, placed(CHUNK_LDU));
      backend.setMarkers([OPEN_JOIN]);
      restIn3d(backend);

      expect(planBuildsIn(backend, taken, halfHeight)).toEqual(await copyOntoTheCanvas());
    },
  );

  it("builds the 2D plan again when shadows are first turned on, which changes every shader", async () => {
    const { backend, taken } = await countedBackend({ ...LOOK, shadows: false });
    buildTown(backend);
    layTownPlan(backend);
    restIn3d(backend);
    backend.setShadows(true);
    restIn3d(backend);

    expect(planBuildsIn(backend, taken, WHOLE_TOWN_HALF_HEIGHT_LDU)).toEqual(
      await copyOntoTheCanvas(),
    );
  });

  it("leaves the shadow map to the first frame that shows something to cast on", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    lookAtTheSky(backend);
    for (let frame = 0; frame < LONG_REST_FRAMES; frame++) passFrame(backend);
    showTown(backend, PERSPECTIVE_VIEW);
    const first = frameOf(backend, taken).draws;
    const settled = frameOf(backend, taken).draws;

    expect(first - settled).toBeGreaterThan(0);
  });

  it("asks for no frame and leaves the 3D view as it was", async () => {
    const { backend, taken } = await countedBackend(LOOK);
    buildTown(backend);
    layTownPlan(backend);
    showTown(backend, PERSPECTIVE_VIEW);
    for (let frame = 0; frame < LONG_REST_FRAMES; frame++) {
      if (backend.needsFrame()) backend.renderFrame(frameStats());
      clockMs += FRAME_MS;
    }
    const stepTo = (at: number) => {
      lookFrom(backend, at, 0, PERSPECTIVE_VIEW);
      return frameOf(backend, taken);
    };
    const before = stepTo(TOWN_CENTRE_LDU + 1);
    for (let frame = 0; frame < LONG_REST_FRAMES; frame++) passFrame(backend);
    const owed = backend.needsFrame();

    expect({ owed, after: stepTo(TOWN_CENTRE_LDU) }).toEqual({ owed: false, after: before });
  });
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
  backend.setFarStuds([STUD]);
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
