import {
  BoxGeometry,
  Color,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Scene,
  type Camera,
  type NodeFrame,
  type Object3D,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import { uniform } from "three/tsl";
import { expect, it } from "vitest";
import { ChunkCullingPipeline } from "./chunk-culling.ts";
import { DrawnParts } from "./drawn-parts.ts";
import { StillScenePass } from "./still-scene-pass.ts";

const NO_CLIPPING = {} as Parameters<ChunkCullingPipeline["project"]>[4];
const WIDTH_PX = 64;
const HEIGHT_PX = 48;
const SKY = "sky";

function solid(name: string, transparent: boolean): Mesh {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicNodeMaterial({ transparent }));
  mesh.name = name;
  return mesh;
}

interface Drawing {
  readonly drawn: ReadonlyArray<string>;
  readonly cleared: boolean;
}

type Step = Drawing | "kept" | "put back";

function kitchen() {
  const scene = new Scene();
  scene.background = new Color(0xffffff);
  const backdrop = uniform(new Color(0x224466));
  scene.backgroundNode = backdrop;
  const overlays = new Group();
  const live = new Group();
  scene.add(new DirectionalLight(), solid("wall", false), solid("window", true), overlays);
  overlays.add(solid("marker", false), live);
  live.add(solid("held brick", true), solid("hover box", true));
  const camera = new PerspectiveCamera();
  camera.position.z = 10;
  const sun = camera.clone();
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  sun.updateMatrixWorld();

  let ghostShown = false;
  const parts = new DrawnParts(camera, live, () => ghostShown);
  const culling = new ChunkCullingPipeline(parts);
  const drawnBy = (seen: Camera): { names: string[]; lights: number } => {
    const names: string[] = [];
    let lights = 0;
    const list = {
      push: (object: Object3D) => names.push(object.name),
      pushLight: () => lights++,
    };
    culling.begin(seen, { frustumArray: null });
    culling.project(scene, seen, 0, list, NO_CLIPPING);
    return { names, lights };
  };

  const steps: Step[] = [];
  const drawnByTheSun: string[][] = [];
  let shownTextures: ReadonlySet<Texture | null> = new Set();
  let width = WIDTH_PX;
  const renderer = {
    info: { render: { drawCalls: 0, triangles: 0 } },
    autoClear: true,
    autoClearColor: true,
    autoClearDepth: true,
    getOutputRenderTarget: () => null,
    getDrawingBufferSize: (size: { set: (width: number, height: number) => void }) =>
      size.set(width, HEIGHT_PX),
    getRenderTarget: () => null,
    getMRT: () => null,
    setRenderTarget: () => undefined,
    setMRT: () => undefined,
    initRenderTarget: () => undefined,
    copyTextureToTexture: (from: Texture) => {
      const step = shownTextures.has(from) ? "kept" : "put back";
      if (steps.at(-1) !== step) steps.push(step);
    },
    render: (_: Scene, seen: Camera) => {
      const { names, lights } = drawnBy(seen);
      if (lights !== 1) throw new Error(`${lights} lights reach the drawing`);
      steps.push({
        drawn: scene.backgroundNode === backdrop ? [SKY, ...names] : names,
        cleared: renderer.autoClear && renderer.autoClearColor && renderer.autoClearDepth,
      });
      drawnByTheSun.push(drawnBy(sun).names);
    },
  };
  culling.renderer = { sortObjects: false } as unknown as WebGPURenderer;
  const pass = new StillScenePass(scene, camera, { samples: 0 }, parts);
  shownTextures = new Set([...pass.renderTarget.textures, pass.renderTarget.depthTexture]);

  return {
    scene,
    backdrop,
    pass,
    drawnByTheSun,
    frame: (stillChanged: boolean, keepsStill = false): ReadonlyArray<Step> => {
      pass.drawNext(stillChanged, keepsStill);
      pass.updateBefore({ renderer } as unknown as NodeFrame);
      return steps.splice(0);
    },
    showGhost: (shown: boolean) => {
      ghostShown = shown;
    },
    widen: () => {
      width *= 2;
    },
  };
}

const EVERYTHING_AT_ONCE: Step = {
  drawn: [SKY, "wall", "window", "marker", "held brick", "hover box"],
  cleared: true,
};
const STILL_PARTS: Step = { drawn: [SKY, "wall", "window", "marker"], cleared: true };
const LIVE_PARTS: Step = { drawn: ["held brick", "hover box"], cleared: false };
const OPAQUE_STILL_PARTS: Step = { drawn: [SKY, "wall", "marker"], cleared: true };
const CLEAR_AND_LIVE_PARTS: Step = {
  drawn: ["window", "held brick", "hover box"],
  cleared: false,
};

it("draws everything at once while the still scene changes, then draws it once and keeps it, and from then on puts it back and draws only the live parts over it, until the still scene changes again", () => {
  const { scene, backdrop, frame } = kitchen();

  expect([frame(true), frame(true), frame(false), frame(false), frame(false)]).toEqual([
    [EVERYTHING_AT_ONCE],
    [EVERYTHING_AT_ONCE],
    [STILL_PARTS, "kept", LIVE_PARTS],
    ["put back", LIVE_PARTS],
    ["put back", LIVE_PARTS],
  ]);
  expect([frame(true), frame(false)]).toEqual([
    [EVERYTHING_AT_ONCE],
    [STILL_PARTS, "kept", LIVE_PARTS],
  ]);
  expect(scene.backgroundNode).toBe(backdrop);
});

it("keeps the still scene of the frame drawn as the view stops, so the first live frame after it already puts it back", () => {
  const { frame } = kitchen();

  expect([frame(true), frame(true, true), frame(false)]).toEqual([
    [EVERYTHING_AT_ONCE],
    [STILL_PARTS, "kept", LIVE_PARTS],
    ["put back", LIVE_PARTS],
  ]);
});

it("draws the see-through still parts with the live ones while a see-through ghost is held, so each blends over what stands behind it", () => {
  const { frame, showGhost } = kitchen();
  frame(false);
  showGhost(true);

  expect([frame(false), frame(false)]).toEqual([
    [OPAQUE_STILL_PARTS, "kept", CLEAR_AND_LIVE_PARTS],
    ["put back", CLEAR_AND_LIVE_PARTS],
  ]);
  showGhost(false);
  expect(frame(false)).toEqual([STILL_PARTS, "kept", LIVE_PARTS]);
});

it("keeps a picture of the new size after the canvas is resized", () => {
  const { pass, frame, widen } = kitchen();
  frame(false);
  const before = pass["kept"]?.width;
  widen();
  frame(true);
  frame(false);

  expect([before, pass["kept"]?.width]).toEqual([WIDTH_PX, 2 * WIDTH_PX]);
});

it("leaves nothing out of what the sun's camera draws into the shadow map, whichever parts the frame draws", () => {
  const { frame, drawnByTheSun } = kitchen();
  frame(true);
  frame(false);
  frame(false);

  const everything = ["wall", "window", "marker", "held brick", "hover box"];
  expect(drawnByTheSun).toEqual([everything, everything, everything, everything]);
});
