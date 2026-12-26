import {
  BoxGeometry,
  DepthTexture,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  RenderTarget,
  Scene,
  type Camera,
  type NodeFrame,
  type Object3D,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import { expect, it } from "vitest";
import { ChunkCullingPipeline } from "./chunk-culling.ts";
import { ShadowCasters, VehicleGroup } from "./drawn-parts.ts";
import { StillShadowNode } from "./still-shadow-node.ts";

const NO_CLIPPING = {} as Parameters<ChunkCullingPipeline["project"]>[4];

function solid(name: string): Mesh {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicNodeMaterial());
  mesh.name = name;
  return mesh;
}

function vehicle(name: string, moves: boolean): VehicleGroup {
  const group = new VehicleGroup();
  group.moves = moves;
  return group.add(solid(name));
}

type Step = { readonly drawn: ReadonlyArray<string>; readonly cleared: boolean } | string;

function railYard() {
  const scene = new Scene();
  const vehicles = new Group();
  const sun = new DirectionalLight();
  sun.position.set(0, 10, 0);
  vehicles.add(vehicle("express", true), vehicle("parked wagon", false));
  scene.add(sun, sun.target, solid("station"), vehicles);
  scene.updateMatrixWorld();

  const casters = new ShadowCasters(sun.shadow.camera, vehicles);
  const culling = new ChunkCullingPipeline(casters);
  culling.renderer = { sortObjects: false } as unknown as WebGPURenderer;
  const node = new StillShadowNode(sun, casters);
  const newShadowMap = () => {
    const { width, height } = sun.shadow.mapSize;
    const shadowMap = new RenderTarget(width, height, {
      depthTexture: new DepthTexture(width, height),
    });
    Object.assign(node, { shadowMap });
    return shadowMap;
  };
  let shadowMap = newShadowMap();

  const steps: Step[] = [];
  const renderer = {
    autoClear: true,
    copyTextureToTexture: (from: Texture) =>
      steps.push(from === shadowMap.depthTexture ? "kept" : "put back"),
    render: (_: Scene, camera: Camera) => {
      const drawn: string[] = [];
      const list = {
        push: (object: Object3D) => drawn.push(object.name),
        pushLight: () => undefined,
      };
      culling.begin(camera, { frustumArray: null });
      culling.project(scene, camera, 0, list, NO_CLIPPING);
      steps.push({ drawn, cleared: renderer.autoClear });
    },
  };

  return {
    draw: (stillChanged: boolean, vehiclesMove: boolean): ReadonlyArray<Step> => {
      node.drawNext(stillChanged, vehiclesMove);
      node.renderShadow({ renderer, scene } as unknown as NodeFrame);
      return steps.splice(0);
    },
    turnShadowsOffAndOn: () => {
      node.dispose();
      shadowMap = newShadowMap();
    },
    node,
  };
}

const EVERYTHING_AT_ONCE: Step = { drawn: ["station", "express", "parked wagon"], cleared: true };
const STILL_CASTERS: Step = { drawn: ["station", "parked wagon"], cleared: true };
const MOVING_CASTERS: Step = { drawn: ["express"], cleared: false };

it("draws every caster at once while nothing moves, and once a train moves keeps the still casters' depth and draws only the moving ones over it", () => {
  const { draw } = railYard();

  expect([draw(true, false), draw(true, true), draw(false, true), draw(false, true)]).toEqual([
    [EVERYTHING_AT_ONCE],
    [STILL_CASTERS, "kept", MOVING_CASTERS],
    ["put back", MOVING_CASTERS],
    ["put back", MOVING_CASTERS],
  ]);
});

it("draws the still casters again after one of them changed, even when the change waited for a later shadow draw", () => {
  const { draw, node } = railYard();
  draw(true, true);
  node.drawNext(true, true);

  expect([draw(false, true), draw(false, true)]).toEqual([
    [STILL_CASTERS, "kept", MOVING_CASTERS],
    ["put back", MOVING_CASTERS],
  ]);
});

it("keeps nothing from the shadow map that turning shadows off threw away", () => {
  const { draw, turnShadowsOffAndOn } = railYard();
  draw(true, true);
  turnShadowsOffAndOn();

  expect(draw(false, true)).toEqual([STILL_CASTERS, "kept", MOVING_CASTERS]);
});
