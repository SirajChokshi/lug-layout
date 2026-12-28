import { plasticColors } from "../palette-colors.test-support.ts";
import { ROOM_FLOOR_RENDER_ORDER } from "./render-orders.ts";
import {
  INHERIT_COLOR,
  type PartAsset,
  type PartMesh,
  type StudPrimitiveAsset,
} from "@brr/catalog";
import { CHUNK_LDU, STUD_LDU } from "@brr/math";
import {
  Box3,
  Color,
  FrontSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  type MeshBasicNodeMaterial,
  InterleavedBufferAttribute,
  Line2NodeMaterial,
  Matrix3,
  MathNode,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  SRGBColorSpace,
  StandardDrawingPipeline,
  UniformNode,
  Vector3,
  WebGLCoordinateSystem,
  WebGPUCoordinateSystem,
  BufferGeometry,
  type Camera,
  type Object3D,
  type Scene,
  type DirectionalLight,
  type LineSegments,
  type Node,
  type WebGPURenderer,
  type BufferAttribute,
  Material,
  type Sphere,
} from "three/webgpu";
import { WebGLRenderer } from "three";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  ChunkInstances,
  ChunkTier,
  EdgeMarker,
  FarModelPlacement,
  GhostSideMarks,
  GhostStreetSide,
  GhostVerdict,
  GuideSegment,
  LookSettings,
  NeededMeshListener,
  PartPalette,
  PlanOverlay,
  TrackEndKind,
  TrackEndMarker,
  WorldBox,
} from "../scene-backend.ts";
import {
  CAMERA_FOV_DEGREES,
  GHOST_PART_PLAIN,
  GHOST_PART_REFUSED,
  GHOST_PART_WARNED,
  PERSPECTIVE_VIEW,
  RAY_FLOATS,
  RAY_NDC_FLOATS,
  RAY_NDC_X,
  RAY_NDC_Y,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  finishIndexOf,
  writePerspectiveView,
} from "../scene-backend.ts";
import { DisposeWatch, drawState, renderablesUnder } from "./dispose-watch.test-support.ts";
import {
  CUE_FITS_SRGB,
  CUE_OPEN_SRGB,
  CUE_REFUSED_SRGB,
  CUE_HOVER_SRGB,
  CUE_SELECTION_HALO_SRGB,
  CUE_SELECTION_SRGB,
  CUE_WARNS_SRGB,
  DISPLAY_SKIRT_SLATE_SRGB,
} from "../design-tokens.ts";
import { edgeIdOf } from "./edge-ids.ts";
import { FINISH_LOOKS } from "./finish-looks.ts";
import { STUD_COLOR_INDEX_SHIFT, studBasisIndexOf } from "./instance-page.ts";
import { ChunkCullingPipeline, ChunkGroup } from "./chunk-culling.ts";
import type { VehicleGroup } from "./drawn-parts.ts";
import type { StillShadowNode } from "./still-shadow-node.ts";
import type { LookPipeline } from "./look-pipeline.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import { KEPT_GENERATIONS } from "./retired-rows.ts";
import { STUD_BASIS_FLOATS, type StudBasisTable } from "./stud-basis-table.ts";
import { STUD_FLAT_PITCH_PX } from "./stud-detail.ts";
import { StudMesh } from "./stud-mesh.ts";
import type { PlanSelection } from "./plan-selection.ts";
import { frameStats, stubRenderer } from "./drawn-frame.test-support.ts";
import { part, triangle } from "./part-asset.test-support.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const LOOKED = new Float64Array(VIEW_FLOATS);

function showView(
  backend: ThreeSceneBackend,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  atX: number,
  atY: number,
  atZ: number,
  planHalfHeight: number = PERSPECTIVE_VIEW,
): void {
  writePerspectiveView(LOOKED, eyeX, eyeY, eyeZ, atX, atY, atZ);
  LOOKED[VIEW_PLAN_HALF_HEIGHT] = planHalfHeight;
  backend.setView(LOOKED);
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const CYCLES = 5;
const HALO_AND_CORE_STROKES = 2;
const TILTED = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
const CLOSE_EYE_LDU = 20;
const DISTANT_EYE_LDU = 10_000_000;
const VIEW_EYE_HEIGHT_LDU = 2_000;
const WELL_PAST_SETTLE_MS = 1_000;
const RED = 4;
const NO_STUDS = {
  count: 0,
  primitiveIndex: new Uint8Array(0),
  colorIndex: new Uint16Array(0),
  matrices: new Float32Array(0),
};

function chunkOf(partIndex: number): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(partIndex),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.from(IDENTITY),
    studs: NO_STUDS,
  };
}

function palette(parts: ReadonlyArray<PartAsset>): PartPalette {
  return {
    detailed: { parts, studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(255)),
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: 255 }]]),
  };
}

interface Instance {
  readonly part: number;
  readonly tilted?: boolean;
  readonly voxelized?: boolean;
}

function chunkWith(instances: ReadonlyArray<Instance>): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: instances.length,
    partIndex: Uint16Array.from(instances, (instance) => instance.part),
    colorIndex: new Uint16Array(instances.length),
    matrices: Float32Array.from(instances.flatMap((i) => (i.tilted ? TILTED : IDENTITY))),
    voxelized: Uint8Array.from(instances, (instance) => (instance.voxelized ? 1 : 0)),
    studs: NO_STUDS,
  };
}

interface Needs {
  readonly call: "hold" | "release";
  readonly detailed: ReadonlyArray<number>;
  readonly far: ReadonlyArray<number>;
}

class RecordingListener implements NeededMeshListener {
  private calls: Needs[] = [];

  hold(detailedIndices: Uint32Array, farIndices: Uint32Array): void {
    this.calls.push({ call: "hold", detailed: [...detailedIndices], far: [...farIndices] });
  }

  release(detailedIndices: Uint32Array, farIndices: Uint32Array): void {
    this.calls.push({ call: "release", detailed: [...detailedIndices], far: [...farIndices] });
  }

  take(): ReadonlyArray<Needs> {
    const calls = this.calls;
    this.calls = [];
    return calls;
  }
}

const PARTS = [part("a", 20), part("b", 20), part("c", 20), part("d", 20), part("e", 20)];
const MIXED = chunkWith([
  { part: 0 },
  { part: 1, tilted: true },
  { part: 2, voxelized: true },
  { part: 3, tilted: true, voxelized: true },
]);
const MIXED_NEAR = { detailed: [0, 1, 2, 3], far: [] };
const MIXED_MID = { detailed: [1, 3], far: [0, 2] };
const MIXED_FAR = { detailed: [1], far: [0] };
const GROWN = chunkWith([{ part: 0 }, { part: 1, tilted: true }, { part: 4 }]);
const GROWN_FAR = { detailed: [1], far: [0, 4] };

function hold(needs: Omit<Needs, "call">): Needs {
  return { call: "hold", ...needs };
}

function release(needs: Omit<Needs, "call">): Needs {
  return { call: "release", ...needs };
}

function tieredBackend(): { backend: ThreeSceneBackend; listener: RecordingListener } {
  const backend = new ThreeSceneBackend();
  const listener = new RecordingListener();
  backend.setNeededMeshListener(listener);
  backend.setPalette(palette(PARTS));
  backend.setFarStuds([]);
  return { backend, listener };
}

it("asks for no part meshes while the 2D plan is shown, and asks for them once the 3D view is shown again", () => {
  const { backend, listener } = tieredBackend();
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  backend["renderer"] = {} as unknown as WebGPURenderer;
  viewDownOn(backend, 0);
  backend.forceTier("near");
  backend.setChunk(1, MIXED);
  const in3D = listener.take();
  showView(backend, 0, FAR_EYE_HEIGHT_LDU, 0, 0, 0, 1, CLOSE_PLAN_HALF_HEIGHT_LDU);
  const enteredPlan = listener.take();
  backend.setChunk(2, GROWN);
  const placedInPlan = listener.take();
  viewDownOn(backend, 0);
  const backIn3D = listener.take();

  expect({ in3D, enteredPlan, placedInPlan, backIn3D }).toEqual({
    in3D: [hold(MIXED_NEAR)],
    enteredPlan: [release(MIXED_NEAR)],
    placedInPlan: [],
    backIn3D: [hold(MIXED_NEAR), hold({ detailed: [0, 1, 4], far: [] })],
  });
});

it("has each chunk hold the part meshes its tier draws, claiming the new lists before releasing the old", () => {
  const { backend, listener } = tieredBackend();

  backend.forceTier("near");
  backend.setChunk(1, MIXED);
  expect(listener.take()).toEqual([hold(MIXED_NEAR)]);
  backend.forceTier("mid");
  expect(listener.take()).toEqual([hold(MIXED_MID), release(MIXED_NEAR)]);
  backend.forceTier("far");
  expect(listener.take()).toEqual([hold(MIXED_FAR), release(MIXED_MID)]);
  backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  expect(listener.take()).toEqual([]);
  backend.setChunk(1, GROWN);
  expect(listener.take()).toEqual([hold(GROWN_FAR), release(MIXED_FAR)]);
  backend.deleteChunk(1);
  expect(listener.take()).toEqual([release(GROWN_FAR)]);
});

it("holds the detailed meshes of see-through parts at every tier that draws them", () => {
  const { backend, listener } = tieredBackend();
  backend.setPalette({
    ...palette(PARTS),
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(TRANSLUCENT)),
  });
  backend.setFarStuds([]);
  backend.forceTier("mid");
  backend.setChunk(1, MIXED);
  expect(listener.take()).toEqual([hold({ detailed: [0, 1, 2, 3], far: [] })]);
  backend.forceTier("far");
  expect(listener.take()).toEqual([
    hold({ detailed: [0, 1], far: [] }),
    release({ detailed: [0, 1, 2, 3], far: [] }),
  ]);
});

it("takes a chunk's tier from the view when it is set and when the eye moves", () => {
  const { backend, listener } = tieredBackend();
  backend.resize(640, 480);
  showView(backend, 0, CLOSE_EYE_LDU, 0, 0, 0, 1);

  backend.setChunk(1, MIXED);
  expect(listener.take()).toEqual([hold(MIXED_NEAR)]);
  showView(backend, 0, DISTANT_EYE_LDU, 0, 0, 0, 1);
  expect(listener.take()).toEqual([hold(MIXED_FAR), release(MIXED_NEAR)]);
  showView(backend, 0, DISTANT_EYE_LDU, 0, 0, 0, 1);
  expect(listener.take()).toEqual([]);
  backend.setChunk(2, MIXED);
  expect(listener.take()).toEqual([hold(MIXED_FAR)]);
});

it("moves chunks set before tiers turn on to their tier's lists, though they keep their instances", () => {
  const backend = new ThreeSceneBackend();
  const listener = new RecordingListener();
  backend.setNeededMeshListener(listener);
  backend.setPalette(palette(PARTS));
  backend.forceTier("mid");

  backend.setChunk(1, MIXED);
  expect(listener.take()).toEqual([hold(MIXED_NEAR)]);
  backend.setFarStuds([]);
  expect(listener.take()).toEqual([hold(MIXED_MID), release(MIXED_NEAR)]);
});

it.each([
  {
    holder: "the ghost hold its part meshes at the detailed level",
    set: (backend: ThreeSceneBackend, model: ChunkInstances) => backend.setGhost(model),
    clear: (backend: ThreeSceneBackend) => backend.setGhost(null),
    mixed: MIXED_NEAR,
    grown: { detailed: [0, 1, 4], far: [] },
  },
  {
    holder: "a vehicle hold the part meshes of every level it can draw",
    set: (backend: ThreeSceneBackend, model: ChunkInstances) => backend.setVehicle(0, model),
    clear: (backend: ThreeSceneBackend) => backend.deleteVehicle(0),
    mixed: { detailed: [0, 1, 2, 3], far: [0, 2] },
    grown: { detailed: [0, 1, 4], far: [0, 4] },
  },
])("has $holder while it is set, whichever tier is drawn", ({ set, clear, mixed, grown }) => {
  const { backend, listener } = tieredBackend();
  backend.forceTier("mid");

  set(backend, MIXED);
  expect(listener.take()).toEqual([hold(mixed)]);
  backend.setPartMeshes([{ index: 1, level: "detailed", part: part("b", 40) }]);
  backend.forceTier("near");
  backend.forceTier("far");
  expect(listener.take()).toEqual([]);
  set(backend, GROWN);
  expect(listener.take()).toEqual([hold(grown), release(mixed)]);
  clear(backend);
  expect(listener.take()).toEqual([release(grown)]);
});

it("swaps meshes, far studs and far model meshes while chunks, a vehicle, a ghost and far models are on the scene", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette([part("a", 20)]));
  backend.addParts([part("b", 40)]);
  backend.setChunk(1, chunkOf(0));
  backend.setChunk(2, chunkOf(1));
  backend.setVehicle(0, chunkOf(0));
  backend.setGhost(chunkOf(1));
  backend.placeGhost(0, 0, 0, 0);
  backend.setFarModel(7, {
    modelIndex: 0,
    originX: 0,
    originZ: 0,
    matrix: Float32Array.from(IDENTITY),
    chunkKeys: [1, 2],
  });

  backend.setPartMeshes([
    { index: 0, level: "detailed", part: part("a", 20) },
    { index: 1, level: "far", part: part("b", 40) },
  ]);
  backend.setFarStuds([]);
  backend.setPartMeshes([{ index: 1, level: "far", part: part("b", 40) }]);
  backend.setFarModelMesh(0, triangle(80));

  expect(() =>
    backend.setPartMeshes([{ index: 2, level: "detailed", part: part("c", 20) }]),
  ).toThrow("part 2 is not in the palette");
});

it("adds none of a group of parts when one of them can't be built, so the next part added takes the index the first of them would have had", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette([part("a", 20)]));
  const unbuildable = {
    ...part("c", 20),
    get mesh(): PartMesh {
      throw new Error("c has no mesh");
    },
  };

  expect(() => backend.addParts([part("b", 20), unbuildable])).toThrow("c has no mesh");
  backend.addParts([part("d", 20)]);

  expect(() =>
    backend.setPartMeshes([
      { index: 1, level: "detailed", part: part("d", 20) },
      { index: 2, level: "detailed", part: part("e", 20) },
    ]),
  ).toThrow("part 2 is not in the palette");
});

function frameDrawn(backend: ThreeSceneBackend): void {
  backend["changed"] = false;
  backend["liveChanged"] = false;
}

function trackEnd(xLdu: number, zLdu = 0): TrackEndMarker {
  return { xLdu, yLdu: 0, zLdu, headingRadians: 0, kind: "open", widthLdu: null };
}

const VIEW_WIDTH_PX = 640;
const VIEW_HEIGHT_PX = 480;
const TABLE_PLAN_HALF_HEIGHT_LDU = 2_400;
const CLOSE_PLAN_HALF_HEIGHT_LDU = 240;
const FAR_EYE_HEIGHT_LDU = 20_000;

const ARROW_HEAD_PART = 0;

function drawnArrows(backend: ThreeSceneBackend, camera: Camera): InstancedBufferGeometry {
  const arrows = backend["trackEndArrows"];
  const mesh = arrows.group.children[0];
  if (
    !(mesh instanceof Mesh) ||
    !(mesh.geometry instanceof InstancedBufferGeometry) ||
    Array.isArray(mesh.material)
  ) {
    throw new Error("no track-end arrow mesh");
  }
  camera.updateMatrixWorld();
  mesh.onBeforeRender(
    null as unknown as Parameters<Mesh["onBeforeRender"]>[0],
    backend["scene"],
    camera,
    mesh.geometry,
    mesh.material,
    arrows.group,
  );
  return mesh.geometry;
}

function drawnHeadBox(geometry: InstancedBufferGeometry): Box3 {
  const slotPart = geometry.getAttribute("slotPart");
  let slot = 0;
  while (slot < geometry.instanceCount && slotPart.getX(slot) !== ARROW_HEAD_PART) slot++;
  if (slot === geometry.instanceCount) throw new Error("no track end arrow is shown");
  const world = slotWorldAt(geometry, slot);
  const positions = geometry.getAttribute("position");
  const vertexParts = geometry.getAttribute("vertexPart");
  const box = new Box3();
  for (let vertex = 0; vertex < positions.count; vertex++) {
    if (vertexParts.getX(vertex) !== ARROW_HEAD_PART) continue;
    box.expandByPoint(new Vector3().fromBufferAttribute(positions, vertex).applyMatrix4(world));
  }
  return box;
}

function trackEndArrowPx(backend: ThreeSceneBackend): number {
  const camera = backend["camera"];
  const box = drawnHeadBox(drawnArrows(backend, camera));
  const middleY = (box.min.y + box.max.y) / 2;
  const middleZ = (box.min.z + box.max.z) / 2;
  const base = new Vector3(box.min.x, middleY, middleZ);
  const tip = new Vector3(box.max.x, middleY, middleZ);
  return Math.round(screenLengthPx(camera, base, tip));
}

it("draws a track end's arrow at its own size up close, and no shorter than 16 px on screen when the 2D plan or the 3D view is zoomed out", () => {
  const backend = new ThreeSceneBackend();
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  backend.setTrackEnds([trackEnd(0)]);
  const arrowPx = (look: () => void) => {
    look();
    return trackEndArrowPx(backend);
  };

  const tablePlan = arrowPx(() =>
    showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1, TABLE_PLAN_HALF_HEIGHT_LDU),
  );
  const closePlan = arrowPx(() =>
    showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1, CLOSE_PLAN_HALF_HEIGHT_LDU),
  );
  const far3d = arrowPx(() => showView(backend, 0, FAR_EYE_HEIGHT_LDU, 0, 0, 0, 1));

  expect({ tablePlan, closePlan }).toEqual({ tablePlan: 16, closePlan: 30 });
  expect(far3d).toBeGreaterThanOrEqual(16);
});

const LARGE_LAYOUT_LDU = 100 * CHUNK_LDU;
const TRACK_WIDTH_LDU = 8 * STUD_LDU;
const TRACK_END_KINDS: ReadonlyArray<TrackEndKind> = ["open", "target", "joinable", "gap"];

function slotWorldAt(geometry: InstancedBufferGeometry, slot: number): Matrix4 {
  return new Matrix4().fromArray(
    [0, 1, 2, 3].flatMap((column) => {
      const attribute = geometry.getAttribute(`slotWorld${column}`);
      return [
        attribute.getX(slot),
        attribute.getY(slot),
        attribute.getZ(slot),
        attribute.getW(slot),
      ];
    }),
  );
}

function drawnArrowBox(geometry: InstancedBufferGeometry): Box3 {
  const slotPart = geometry.getAttribute("slotPart");
  const positions = geometry.getAttribute("position");
  const rims = geometry.getAttribute("vertexRim");
  const vertexParts = geometry.getAttribute("vertexPart");
  const box = new Box3();
  for (let slot = 0; slot < geometry.instanceCount; slot++) {
    const world = slotWorldAt(geometry, slot);
    for (let vertex = 0; vertex < positions.count; vertex++) {
      if (vertexParts.getX(vertex) !== slotPart.getX(slot)) continue;
      const surface = new Vector3().fromBufferAttribute(positions, vertex);
      const rim = new Vector3().fromBufferAttribute(rims, vertex).add(surface);
      box.expandByPoint(surface.applyMatrix4(world)).expandByPoint(rim.applyMatrix4(world));
    }
  }
  if (box.isEmpty()) throw new Error("no track end arrow is shown");
  return box;
}

function screenLengthPx(camera: Camera, from: Vector3, to: Vector3): number {
  const a = from.clone().project(camera);
  const b = to.clone().project(camera);
  return Math.hypot(((b.x - a.x) * VIEW_WIDTH_PX) / 2, ((b.y - a.y) * VIEW_HEIGHT_PX) / 2);
}

it("keeps a track end's marker, in every state's shape with its outline, no larger on screen than the track end it marks when a large layout is fitted in 3D or in the 2D plan, and at its own size up close", () => {
  const backend = new ThreeSceneBackend();
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  const fittedEyeHeightLdu = LARGE_LAYOUT_LDU / 2 / Math.tan((CAMERA_FOV_DEGREES * Math.PI) / 360);
  const onScreen = (look: () => void) => {
    look();
    const camera = backend["camera"];
    const box = drawnArrowBox(drawnArrows(backend, camera));
    const size = box.getSize(new Vector3());
    const at = new Vector3(box.min.x, box.min.y, (box.min.z + box.max.z) / 2);
    const arrowPx = Math.max(
      screenLengthPx(camera, at, at.clone().setX(at.x + size.x)),
      screenLengthPx(camera, at, at.clone().setZ(at.z + size.z)),
    );
    const endPx = screenLengthPx(camera, at, at.clone().setZ(at.z + TRACK_WIDTH_LDU));
    return { arrowPx: Math.round(arrowPx), endPx: Math.round(endPx) };
  };

  const fitted = TRACK_END_KINDS.flatMap((kind) => {
    backend.setTrackEnds([{ ...trackEnd(0), kind, widthLdu: TRACK_WIDTH_LDU }]);
    return [
      { kind, view: "3D", ...onScreen(() => showView(backend, 0, fittedEyeHeightLdu, 0, 0, 0, 1)) },
      {
        kind,
        view: "plan",
        ...onScreen(() =>
          showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1, LARGE_LAYOUT_LDU / 2),
        ),
      },
    ];
  });
  backend.setTrackEnds([{ ...trackEnd(0), widthLdu: TRACK_WIDTH_LDU }]);
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1, CLOSE_PLAN_HALF_HEIGHT_LDU);
  const closeUp = trackEndArrowPx(backend);
  backend.setTrackEnds([trackEnd(0)]);
  const closeUpWithoutWidth = trackEndArrowPx(backend);

  expect(fitted.filter(({ arrowPx, endPx }) => arrowPx === 0 || arrowPx > endPx)).toEqual([]);
  expect(closeUp).toBe(closeUpWithoutWidth);
});

function edgeMarker(minX: number, minZ = 0): EdgeMarker {
  return {
    kind: "open",
    box: { minX, minY: 0, minZ, maxX: minX + 20, maxY: 8, maxZ: minZ + 20 },
  };
}

it("keeps the ghost it shows, asking for no frame, when sent the same model again, and rebuilds it for another", () => {
  const { backend, listener } = tieredBackend();
  backend.setGhost(chunkOf(0));
  const before: unknown = backend["ghost"];
  listener.take();
  frameDrawn(backend);

  backend.setGhost(backend["ghostModel"]);
  expect(backend["ghost"]).toBe(before);
  expect(listener.take()).toEqual([]);
  expect(backend.needsFrame()).toBe(false);

  backend.setGhost(chunkOf(1));
  expect(listener.take()).toEqual([
    hold({ detailed: [1], far: [] }),
    release({ detailed: [0], far: [] }),
  ]);
  expect(backend.needsFrame()).toBe(true);
});

it("asks for a frame once its WebGL2 context is lost, so an editor that is drawing nothing still draws the frame that reports the loss", () => {
  const { backend } = tieredBackend();
  const canvas = new EventTarget();
  const renderer = { backend: {} } as unknown as WebGPURenderer;
  backend["renderer"] = renderer;
  backend["watchForFailure"](renderer, canvas as unknown as HTMLCanvasElement);
  frameDrawn(backend);
  const whileDrawn = backend.needsFrame();

  canvas.dispatchEvent(new Event("webglcontextlost"));

  expect({ whileDrawn, onceLost: backend.needsFrame() }).toEqual({
    whileDrawn: false,
    onceLost: true,
  });
  expect(() => backend.renderFrame(frameStats())).toThrow("WebGL2 context lost");
});

it("has the ghost hold a part it only gains and release one it only loses, and keep its meshes for the same parts in another order", () => {
  const { backend, listener } = tieredBackend();
  const twoParts = { detailed: [0, 1], far: [] };
  const threeParts = { detailed: [0, 1, 4], far: [] };

  backend.setGhost(chunkWith([{ part: 0 }, { part: 1 }]));
  expect(listener.take()).toEqual([hold(twoParts)]);
  backend.setGhost(chunkWith([{ part: 4 }, { part: 0 }, { part: 1 }]));
  expect(listener.take()).toEqual([hold(threeParts), release(twoParts)]);
  backend.setGhost(chunkWith([{ part: 0 }, { part: 1 }]));
  expect(listener.take()).toEqual([hold(twoParts), release(threeParts)]);
  backend.setGhost(chunkWith([{ part: 1 }, { part: 0 }]));
  expect(listener.take()).toEqual([]);
});

function drawnEdgeMarkers(backend: ThreeSceneBackend): string[] {
  const mesh = backend["edgeMarkers"].group.children[0];
  if (!(mesh instanceof Mesh) || !(mesh.geometry instanceof InstancedBufferGeometry)) {
    throw new Error("no edge marker mesh");
  }
  const translation = mesh.geometry.getAttribute("slotWorld3");
  const slots = translation instanceof InterleavedBufferAttribute ? translation.data : undefined;
  return Array.from(
    { length: mesh.geometry.instanceCount },
    (_, slot) =>
      `at x ${translation.getX(slot)}, z ${translation.getZ(slot)}, upload ${slots?.version ?? -1}`,
  );
}

it("draws the same edge markers, asking for no frame and uploading nothing, when sent the same markers again, and the new ones for others", () => {
  const { backend } = tieredBackend();
  const markers = [edgeMarker(0)];
  backend.setMarkers(markers);
  const before = drawnEdgeMarkers(backend);
  frameDrawn(backend);

  backend.setMarkers(markers);
  const resent = { frame: backend.needsFrame(), drawn: drawnEdgeMarkers(backend) };
  backend.setMarkers([edgeMarker(40)]);

  expect({
    before,
    resent,
    other: { frame: backend.needsFrame(), drawn: drawnEdgeMarkers(backend) },
  }).toEqual({
    before: ["at x 10, z 10, upload 1"],
    resent: { frame: false, drawn: ["at x 10, z 10, upload 1"] },
    other: { frame: true, drawn: ["at x 50, z 10, upload 2"] },
  });
});

it("draws the edge markers from the render origin, moving them when the eye rebases it and placing new ones from it", () => {
  const { backend } = tieredBackend();
  const chunkX = 20;
  const chunkZ = -13;
  const originX = chunkX * CHUNK_LDU;
  const originZ = chunkZ * CHUNK_LDU;
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1);
  backend.setMarkers([edgeMarker(originX + 10, originZ + 30)]);

  showView(backend, originX + 10, VIEW_EYE_HEIGHT_LDU, originZ + 30, originX + 10, 0, originZ + 31);
  const rebased = drawnEdgeMarkers(backend);
  backend.setMarkers([edgeMarker(originX + 50, originZ + 70)]);

  expect({ rebased, placedAfter: drawnEdgeMarkers(backend) }).toEqual({
    rebased: ["at x 20, z 40, upload 2"],
    placedAfter: ["at x 60, z 80, upload 3"],
  });
});

function drawnTrackEnds(backend: ThreeSceneBackend): string[] {
  const geometry = drawnArrows(backend, backend["perspective"]);
  const translation = geometry.getAttribute("slotWorld3");
  return Array.from(
    { length: geometry.instanceCount },
    (_, slot) => `at x ${translation.getX(slot)}, z ${translation.getZ(slot)}`,
  );
}

function viewDownOn(backend: ThreeSceneBackend, x: number): void {
  showView(backend, x, VIEW_EYE_HEIGHT_LDU, 0, x, 0, 1);
}

it("draws the same track-end arrows, asking for no frame, when sent the same markers again, and the new ones for others", () => {
  const { backend } = tieredBackend();
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  viewDownOn(backend, 0);
  const markers = [trackEnd(0)];
  backend.setTrackEnds(markers);
  const before = drawnTrackEnds(backend);
  frameDrawn(backend);

  backend.setTrackEnds(markers);
  const resent = { frame: backend.needsFrame(), drawn: drawnTrackEnds(backend) };
  backend.setTrackEnds([trackEnd(40)]);

  expect({
    before,
    resent,
    other: { frame: backend.needsFrame(), drawn: drawnTrackEnds(backend) },
  }).toEqual({
    before: ["at x 0, z 0", "at x 0, z 0"],
    resent: { frame: false, drawn: ["at x 0, z 0", "at x 0, z 0"] },
    other: { frame: true, drawn: ["at x 40, z 0", "at x 40, z 0"] },
  });
});

it("draws the track-end arrows from the render origin, moving them when the eye rebases it and placing new ones from it", () => {
  const { backend } = tieredBackend();
  const chunkX = 20;
  const chunkZ = -13;
  const originX = chunkX * CHUNK_LDU;
  const originZ = chunkZ * CHUNK_LDU;
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1);
  backend.setTrackEnds([trackEnd(originX + 10, originZ + 30)]);

  showView(backend, originX + 10, VIEW_EYE_HEIGHT_LDU, originZ + 30, originX + 10, 0, originZ + 31);
  const rebased = drawnTrackEnds(backend);
  backend.setTrackEnds([trackEnd(originX + 50, originZ + 70)]);

  expect({ rebased, placedAfter: drawnTrackEnds(backend) }).toEqual({
    rebased: ["at x 10, z 30", "at x 10, z 30"],
    placedAfter: ["at x 50, z 70", "at x 50, z 70"],
  });
});

function ruler(x: number, z: number): GuideSegment {
  return { kind: "ruler", ax: x, ay: 0, az: z, bx: x + 40, by: 0, bz: z };
}

function drawnGuideOffset(backend: ThreeSceneBackend): string {
  const world = backend["guides"].lines.matrixWorld.elements;
  return `at x ${world[12]}, z ${world[14]}`;
}

it("draws the guides from the render origin, moving them when the eye rebases it and placing new ones from it", () => {
  const { backend } = tieredBackend();
  const originX = 20 * CHUNK_LDU;
  const originZ = -13 * CHUNK_LDU;
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1);
  backend.setGuides([ruler(originX + 10, originZ + 30)]);

  showView(backend, originX + 10, VIEW_EYE_HEIGHT_LDU, originZ + 30, originX + 10, 0, originZ + 31);
  const rebased = drawnGuideOffset(backend);
  backend.setGuides([ruler(originX + 50, originZ + 70)]);

  expect({ rebased, placedAfter: drawnGuideOffset(backend) }).toEqual({
    rebased: "at x 10, z 30",
    placedAfter: "at x 50, z 70",
  });
});

function tableAt(x: number, z: number) {
  return { minX: x, minZ: z, maxX: x + 240, maxZ: z + 160 };
}

function drawnRect(object: Mesh | LineSegments): string {
  if (!object.visible) return "none";
  const world = object.matrixWorld.elements;
  return `at x ${world[12]}, z ${world[14]}, ${world[0]} by ${world[10]}`;
}

function drawnStage(backend: ThreeSceneBackend) {
  const table: Mesh = backend["ground"]["table"];
  const extent: LineSegments = backend["ground"]["extent"];
  const world = table.matrixWorld.elements;
  return {
    table: drawnRect(table),
    skirtDownTo: table.visible ? world[13] - world[5] / 2 : null,
    extent: drawnRect(extent),
  };
}

it("draws the display stage, and its extent while something is held, from the render origin, moving them when the eye rebases it, placing new ones from it, and none without a stage", () => {
  const { backend } = tieredBackend();
  const originX = 20 * CHUNK_LDU;
  const originZ = -13 * CHUNK_LDU;
  const ground = { topYLdu: -4, floorYLdu: -1879, grid: true };
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1);
  backend.setGround({ ...ground, table: tableAt(originX - 100, originZ - 60) });

  showView(backend, originX + 10, VIEW_EYE_HEIGHT_LDU, originZ + 30, originX + 10, 0, originZ + 31);
  const rebased = drawnStage(backend);
  backend.setGhost(chunkOf(0));
  const held = drawnStage(backend);
  backend.setGround({ ...ground, table: tableAt(originX + 200, originZ + 40) });
  const placedAfter = drawnStage(backend);
  backend.setGhost(null);
  const released = drawnStage(backend);
  backend.setGround({ ...ground, table: null });

  expect({ rebased, held, placedAfter, released, without: drawnStage(backend) }).toEqual({
    rebased: { table: "at x 20, z 20, 240 by 160", skirtDownTo: -388, extent: "none" },
    held: {
      table: "at x 20, z 20, 240 by 160",
      skirtDownTo: -388,
      extent: "at x 20, z 20, 240 by 160",
    },
    placedAfter: {
      table: "at x 320, z 120, 240 by 160",
      skirtDownTo: -388,
      extent: "at x 320, z 120, 240 by 160",
    },
    released: { table: "at x 320, z 120, 240 by 160", skirtDownTo: -388, extent: "none" },
    without: { table: "none", skirtDownTo: null, extent: "none" },
  });
});

function roomLook(backend: ThreeSceneBackend) {
  const ground = backend["ground"];
  const group: Object3D = backend["planOverlayGroup"];
  let floors = 0;
  let outlines = 0;
  group.traverse((object) => {
    if (object.type === "LineSegments") outlines++;
    else if (object instanceof Mesh && object.renderOrder === ROOM_FLOOR_RENDER_ORDER) floors++;
  });
  return {
    outsideDarkened: ground["roomShown"].value === 1,
    skirt: ground["skirt"].value.getHex(),
    floors,
    outlines,
  };
}

it("darkens the floor outside a plan's rooms and tints the backdrop while the plan's own room floors and its one outline stay as drawn, however many rooms it has, and colours the stage's skirt as chosen", () => {
  const { backend } = tieredBackend();
  const ground = { topYLdu: -4, floorYLdu: -1879, grid: true, table: tableAt(-100, -60) };
  backend.setGround(ground);
  const plain = roomLook(backend);
  const many = Array.from({ length: 12 }, (_v, at) => worldBox(at * 1400, 0, 1280));
  backend.setPlanOverlays([{ ...room(0), floors: many, tables: [] }]);
  const roomed = roomLook(backend);
  backend.setGround({ ...ground, skirtSrgb: 0x9b2335 });
  const dressed = roomLook(backend);
  backend.setPlanOverlays([{ ...room(0), tables: [], active: false }]);
  const inactive = roomLook(backend);

  expect({ plain, roomed, dressed, inactive }).toEqual({
    plain: { outsideDarkened: false, skirt: DISPLAY_SKIRT_SLATE_SRGB, floors: 0, outlines: 0 },
    roomed: { outsideDarkened: true, skirt: DISPLAY_SKIRT_SLATE_SRGB, floors: 12, outlines: 1 },
    dressed: { outsideDarkened: true, skirt: 0x9b2335, floors: 12, outlines: 1 },
    inactive: { outsideDarkened: false, skirt: 0x9b2335, floors: 1, outlines: 1 },
  });
});

type ViewKind = "3D view" | "2D plan";

function laidOut(view: ViewKind): ThreeSceneBackend {
  const { backend } = tieredBackend();
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  if (view === "2D plan") {
    showView(backend, 0, FAR_EYE_HEIGHT_LDU, 0, 0, 0, 1, CLOSE_PLAN_HALF_HEIGHT_LDU);
  } else viewDownOn(backend, 0);
  backend.setChunk(1, chunkOf(0));
  backend.setGround({ topYLdu: -8, floorYLdu: -1879, grid: true, table: tableAt(-100, -60) });
  return backend;
}

function markedUp(backend: ThreeSceneBackend): void {
  const box = worldBox(0, 0, 40);
  backend.setGhost(chunkOf(1));
  backend.placeGhost(40, 0, 0, 0);
  backend.setGhostVerdict({ tone: "refused", hit: box, blockers: [], precise: true });
  backend.setSelectionBoxes([box]);
  backend.setIssueBoxes([worldBox(80, 0, 20)]);
  backend.setMarkers([edgeMarker(0)]);
  backend.setTrackEnds([trackEnd(0)]);
  backend.setGuides([ruler(0, 0)]);
  backend.setNoteShapes({
    y: 8,
    areas: [{ outline: Float64Array.of(0, 0, 40, 0, 40, 40), rgb: 0x3366cc }],
    paths: [{ points: Float64Array.of(0, 0, 60, 60), closed: false, rgb: 0x3366cc }],
  });
}

function renderedScene(backend: ThreeSceneBackend): Object3D | undefined {
  let drawnFrom: Object3D | undefined;
  backend["renderer"] = stubRenderer((scene) => {
    drawnFrom = scene;
  });
  backend.renderFrame(frameStats());
  return drawnFrom;
}

function drawnScene(backend: ThreeSceneBackend): string[] {
  const drawn: string[] = [];
  renderedScene(backend)?.traverseVisible((object) => {
    if ("geometry" in object) drawn.push(`${object.type} order ${object.renderOrder}`);
  });
  return drawn.toSorted();
}

const REPLACED_SQUARE = {
  y: 6,
  segments: Float64Array.of(0, 0, 320, 0, 320, 0, 320, 80, 320, 80, 0, 80, 0, 80, 0, 0),
};

function holdCuttingIn(backend: ThreeSceneBackend): void {
  backend.setGhost(chunkOf(1), null, { parts: null, studs: null, replaced: REPLACED_SQUARE });
}

function ribbonShown(backend: ThreeSceneBackend): boolean {
  drawnScene(backend);
  return backend["replacedOutlines"].ribbons.visible;
}

it("outlines the pieces a cutting-in blueprint replaces in the 3D view and leaves that outline to the plan's own ink in the 2D plan, whichever view the blueprint was first held in", () => {
  const fromThreeD = laidOut("3D view");
  holdCuttingIn(fromThreeD);
  const inThreeD = ribbonShown(fromThreeD);
  showView(fromThreeD, 0, FAR_EYE_HEIGHT_LDU, 0, 0, 0, 1, CLOSE_PLAN_HALF_HEIGHT_LDU);
  const afterSwitchingToPlan = ribbonShown(fromThreeD);
  viewDownOn(fromThreeD, 0);
  const backInThreeD = ribbonShown(fromThreeD);

  const fromPlan = laidOut("2D plan");
  drawnScene(fromPlan);
  holdCuttingIn(fromPlan);
  const heldInPlan = fromPlan["replacedOutlines"].ribbons.visible;
  const drawnInPlan = ribbonShown(fromPlan);
  fromPlan.setGhost(null);
  viewDownOn(fromPlan, 0);
  const clearedInThreeD = ribbonShown(fromPlan);

  expect({
    inThreeD,
    afterSwitchingToPlan,
    backInThreeD,
    heldInPlan,
    drawnInPlan,
    clearedInThreeD,
  }).toEqual({
    inThreeD: true,
    afterSwitchingToPlan: false,
    backInThreeD: true,
    heldInPlan: false,
    drawnInPlan: false,
    clearedInThreeD: false,
  });
});

it.each<ViewKind>(["3D view", "2D plan"])(
  "with its overlays hidden the %s draws exactly what a layout on its display table without a ghost, selection, issues, road joins, track ends, guides or notes draws, and shows them all again after",
  (view) => {
    const plain = drawnScene(laidOut(view));
    const backend = laidOut(view);
    markedUp(backend);

    const marked = drawnScene(backend);
    backend.setOverlaysShown(false);
    const hidden = drawnScene(backend);
    backend.setOverlaysShown(true);

    expect({ hidden, markedDrawsMore: marked.length > plain.length }).toEqual({
      hidden: plain,
      markedDrawsMore: true,
    });
    expect(drawnScene(backend)).toEqual(marked);
  },
);

it.each<ViewKind>(["3D view", "2D plan"])(
  "draws the hover outline in the %s, and hides it with the other overlays",
  (view) => {
    const backend = laidOut(view);
    const plain = drawnScene(backend);
    backend.setHoverBoxes([worldBox(0, 0, 40)]);
    const hovered = drawnScene(backend);
    backend.setOverlaysShown(false);
    const hidden = drawnScene(backend);

    expect({ drawsMore: hovered.length > plain.length, hidden }).toEqual({
      drawsMore: true,
      hidden: plain,
    });
  },
);

function orderOf(object: Object3D): DrawnOrder {
  const { material } = object as Object3D & { material: { transparent: boolean } };
  return { pass: material.transparent ? 1 : 0, order: object.renderOrder };
}

function hoverStrokes(backend: ThreeSceneBackend): Object3D[] {
  const strokes: Object3D[] = [];
  const hover: Object3D = backend["hoverGroup"];
  hover.traverseVisible((object) => {
    if ("geometry" in object) strokes.push(object);
  });
  return strokes;
}

it.each<ViewKind>(["3D view", "2D plan"])(
  "outlines the hovered box in the %s with one hover-token stroke narrower than the selection's core, drawn over the layout and under the selection",
  (view) => {
    const backend = laidOut(view === "3D view" ? "2D plan" : "3D view");
    const hovered = worldBox(0, 0, 40);
    backend.setMarkers([edgeMarker(0)]);
    backend.setTrackEnds([trackEnd(0)]);
    backend.setHoverBoxes([hovered]);
    backend.setSelectionBoxes([hovered]);
    drawnOrders(backend);
    if (view === "3D view") viewDownOn(backend, 0);
    else showView(backend, 0, FAR_EYE_HEIGHT_LDU, 0, 0, 0, 1, CLOSE_PLAN_HALF_HEIGHT_LDU);
    drawnOrders(backend);

    const strokes = hoverStrokes(backend);
    const material = (strokes[0] as Object3D & { material: unknown }).material;
    if (!(material instanceof Line2NodeMaterial)) throw new Error("not a wide line");
    const selection: Object3D = backend["selectionGroup"];
    const selectionStrokes: Object3D[] = [];
    selection.traverse((object) => {
      if ("geometry" in object) selectionStrokes.push(object);
    });
    const selectionCore = selectionStrokes.at(-1) as (Object3D & { material: unknown }) | undefined;
    if (!selectionCore || !(selectionCore.material instanceof Line2NodeMaterial)) {
      throw new Error("no selection core");
    }
    const plan: { readonly root: Object3D } = backend["plan"];
    const planDrawings: Object3D[] = [];
    plan.root.traverse((object) => {
      if ("geometry" in object && "material" in object) planDrawings.push(object);
    });
    const planSelection: PlanSelection = backend["planSelection"];
    const selected: Object3D[] = [];
    (view === "3D view" ? selection : planSelection.group).traverse((object) => {
      if ("geometry" in object) selected.push(object);
    });
    const extent: Object3D = backend["ground"]["extent"];
    const hover = strokes.map(orderOf);

    expect({
      strokes: strokes.length,
      srgb: material.color.getHex(),
      narrowerThanSelection: material.linewidth < selectionCore.material.linewidth,
      overLayout:
        view === "3D view"
          ? hover.every((stroke) => drawnLater(stroke, orderOf(extent)))
          : planDrawings.length > 0 &&
            hover.every((stroke) =>
              planDrawings
                .filter((drawing) =>
                  selected.every((s) => drawnLater(orderOf(s), orderOf(drawing))),
                )
                .every((drawing) => drawnLater(stroke, orderOf(drawing))),
            ),
      underSelection:
        selected.length > 0 &&
        hover.every((stroke) => selected.every((s) => drawnLater(orderOf(s), stroke))),
    }).toEqual({
      strokes: 1,
      srgb: CUE_HOVER_SRGB,
      narrowerThanSelection: true,
      overLayout: true,
      underSelection: true,
    });
  },
);

interface FrameAsked {
  readonly stillChanged: boolean;
  readonly keepsStill: boolean;
}

function framesAsked(backend: ThreeSceneBackend): () => FrameAsked[] {
  const asked: FrameAsked[] = [];
  backend["renderer"] = {
    ...stubRenderer(),
    domElement: { width: VIEW_WIDTH_PX, height: VIEW_HEIGHT_PX },
    setSize: () => undefined,
  } as unknown as WebGPURenderer;
  backend["pipeline"] = {
    resize: () => undefined,
    render: (stillChanged: boolean, keepsStill: boolean) =>
      asked.push({ stillChanged, keepsStill }),
  } as unknown as LookPipeline;
  return () => {
    backend.renderFrame(frameStats());
    return asked.splice(0);
  };
}

const LIVE_CHANGES: ReadonlyArray<readonly [string, (backend: ThreeSceneBackend) => void]> = [
  ["the hover box", (backend) => backend.setHoverBoxes([worldBox(20, 0, 20)])],
  ["the selection", (backend) => backend.setSelectionBoxes([worldBox(20, 0, 20)])],
  ["an issue's box", (backend) => backend.setIssueBoxes([worldBox(20, 0, 20)])],
  ["where the ghost is", (backend) => backend.placeGhost(80, 0, 0, 1)],
  ["which model the ghost shows", (backend) => backend.setGhost(chunkOf(0))],
  [
    "the ghost's verdict",
    (backend) => backend.setGhostVerdict({ tone: "fits", hit: null, blockers: [], precise: true }),
  ],
  ["the track ends", (backend) => backend.setTrackEnds([trackEnd(40)])],
  ["a guide", (backend) => backend.setGuides([ruler(20, 20)])],
  ["a note's shapes", (backend) => backend.setNoteShapes({ y: 8, areas: [], paths: [] })],
];

const STILL_CHANGES: ReadonlyArray<readonly [string, (backend: ThreeSceneBackend) => void]> = [
  ["a chunk", (backend) => backend.setChunk(1, chunkOf(1))],
  ["a train car's pose", (backend) => backend.setVehiclePose(1, 40, 8, 0, 0)],
  ["the road joins", (backend) => backend.setMarkers([edgeMarker(40)])],
  ["the table", (backend) => backend.setGround(null)],
  ["the camera", (backend) => viewDownOn(backend, 40)],
  ["the canvas size", (backend) => backend.resize(VIEW_WIDTH_PX * 2, VIEW_HEIGHT_PX)],
];

it.each([
  ...LIVE_CHANGES.map(([what, change]) => ({ what, change, stillChanged: false })),
  ...STILL_CHANGES.map(([what, change]) => ({ what, change, stillChanged: true })),
])(
  "asks for a frame when $what changed, redrawing the still scene in it: $stillChanged",
  ({ change, stillChanged }) => {
    stopClock();
    const backend = laidOut("3D view");
    backend.setVehicle(1, chunkOf(0));
    markedUp(backend);
    const nextFrame = framesAsked(backend);
    nextFrame();
    nextFrame();

    change(backend);

    expect(backend.needsFrame()).toBe(true);
    expect(nextFrame()).toEqual([{ stillChanged, keepsStill: false }]);
    expect(backend.needsFrame()).toBe(false);
  },
);

it("keeps the still scene in the first frame drawn after the view stops moving", () => {
  const backend = laidOut("3D view");
  const nextFrame = framesAsked(backend);
  nextFrame();
  nextFrame();
  const kept: boolean[] = [];
  for (const x of [40, 80, 80, 80]) {
    viewDownOn(backend, x);
    kept.push(...nextFrame().map(({ keepsStill }) => keepsStill));
  }

  expect(kept).toEqual([false, false, true, false]);
});

it("draws at a new screen's pixel ratio, with its selection and hover strokes as wide in CSS pixels as before", () => {
  const backend = new ThreeSceneBackend();
  const buffer = { ratio: 1, width: 0, height: 0 };
  const renderer = {
    getPixelRatio: () => buffer.ratio,
    setPixelRatio: (ratio: number) => {
      buffer.ratio = ratio;
    },
    setSize: (width: number, height: number) => {
      buffer.width = width * buffer.ratio;
      buffer.height = height * buffer.ratio;
    },
    domElement: buffer,
  } as unknown as WebGPURenderer;
  backend["renderer"] = renderer;
  const strokes = backend["selectionStrokes"];
  const halo = strokes["halo"];
  if (halo === undefined) throw new Error("Selection strokes need a halo");
  const widthsPx = () => [
    halo.linewidth,
    strokes["core"].linewidth,
    backend["hoverStrokes"]["core"].linewidth,
  ];
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX, 1);
  const onePixel = widthsPx();

  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX, 2);

  expect({ ...buffer, strokes: widthsPx() }).toEqual({
    ratio: 2,
    width: 2 * VIEW_WIDTH_PX,
    height: 2 * VIEW_HEIGHT_PX,
    strokes: onePixel.map((width) => 2 * width),
  });
});

interface DrawnOrder {
  readonly pass: number;
  readonly order: number;
}

function drawnOrders(backend: ThreeSceneBackend): DrawnOrder[] {
  const drawn: DrawnOrder[] = [];
  renderedScene(backend)?.traverseVisible((object) => {
    if (!("material" in object)) return;
    const { material } = object as Object3D & { material: { transparent: boolean } };
    drawn.push({ pass: material.transparent ? 1 : 0, order: object.renderOrder });
  });
  return drawn;
}

function addedOrders(before: DrawnOrder[], after: DrawnOrder[]): DrawnOrder[] {
  const left = [...before];
  return after.filter((drawn) => {
    const at = left.findIndex((was) => was.pass === drawn.pass && was.order === drawn.order);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

function drawnLater(a: DrawnOrder, b: DrawnOrder): boolean {
  return a.pass !== b.pass ? a.pass > b.pass : a.order > b.order;
}

it.each<ViewKind>(["3D view", "2D plan"])(
  "draws what blocks a refused ghost over the parts, the plan's drawings and the held ghost in the %s, and clears it when nothing blocks",
  (view) => {
    const backend = laidOut(view);
    backend["stageOverlays"]();
    backend.setGhost(chunkOf(1));
    backend.placeGhost(40, 0, 0, 0);
    const refused = { tone: "refused", hit: null, precise: false } as const;
    backend.setGhostVerdict({ ...refused, blockers: [] });
    const under = drawnOrders(backend);
    backend.setGhostVerdict({ ...refused, blockers: [worldBox(0, 0, 40)] });
    const blocked = drawnOrders(backend);
    const blockers = addedOrders(under, blocked);
    backend.setGhostVerdict({ ...refused, blockers: [] });

    expect({
      drawn: blockers.length > 0,
      overEverything: blockers.every((blocker) =>
        under.every((below) => drawnLater(blocker, below)),
      ),
      cleared: drawnOrders(backend).length,
    }).toEqual({ drawn: true, overEverything: true, cleared: under.length });
  },
);

it("leaves a placed ghost where it is, asking for no frame, when placed at the same pose, and moves it for another", () => {
  const { backend } = tieredBackend();
  backend.setGhost(chunkOf(0));
  backend.placeGhost(40, 8, 60, 1);
  const ghost: Object3D | undefined = backend["ghost"];
  frameDrawn(backend);

  backend.placeGhost(40, 8, 60, 1);
  expect(backend.needsFrame()).toBe(false);

  backend.placeGhost(80, 8, 60, 1);
  expect(backend.needsFrame()).toBe(true);
  expect(ghost?.position.x).toBe(80);
});

function streetMarks(streets: ReadonlyArray<GhostStreetSide>): GhostSideMarks {
  return {
    count: 0,
    x: new Float64Array(0),
    z: new Float64Array(0),
    outwardX: new Int8Array(0),
    outwardZ: new Int8Array(0),
    kind: new Uint8Array(0),
    streets,
  };
}

function isStreetArrow(child: Object3D): child is Mesh {
  return child instanceof Mesh && !(child instanceof InstancedMesh);
}

function farthestPoint(mesh: Mesh, outwardX: number, outwardZ: number): ReadonlyArray<number> {
  const positions = mesh.geometry.getAttribute("position");
  const point = new Vector3();
  let best: Vector3 | null = null;
  for (let k = 0; k < positions.count; k++) {
    point.fromBufferAttribute(positions, k).applyMatrix4(mesh.matrixWorld);
    const reach = point.x * outwardX + point.z * outwardZ;
    if (best === null || reach > best.x * outwardX + best.z * outwardZ) best = point.clone();
  }
  return best ? [best.x, best.y, best.z].map((value) => Math.round(value)) : [];
}

it("draws a held model's street side as a flat arrow on the ghost, pointing out of that side at the walkway's height wherever the ghost is placed and turned, and drops it with a ghost that has none", () => {
  const { backend } = tieredBackend();
  const street = { x: 320, yLdu: 8, z: 0, outwardX: 1, outwardZ: 0, halfLength: 300 };
  backend.setGhost(chunkOf(0), null, null, streetMarks([street]));
  backend.placeGhost(40, 8, 60, 1);
  const ghost: Object3D | undefined = backend["ghost"];
  const arrow = ghost?.children.find(isStreetArrow);
  const [tipX, tipY, tipZ] = arrow ? farthestPoint(arrow, 0, -1) : [];
  const walkwayEdgeZ = 60 - street.x;
  backend.setGhost(chunkOf(1), null, null, streetMarks([]));
  const after: Object3D | undefined = backend["ghost"];

  expect({
    tipOnCentreLine: [tipX, tipY],
    tipBeyondWalkway: (tipZ ?? 0) < walkwayEdgeZ,
    arrowsAfter: after?.children.filter(isStreetArrow).length,
  }).toEqual({
    tipOnCentreLine: [40, 17],
    tipBeyondWalkway: true,
    arrowsAfter: 0,
  });
});

it("adds a street side that arrives after the held model to the ghost already drawn, where it stands", () => {
  const { backend } = tieredBackend();
  const street = { x: 320, yLdu: 8, z: 0, outwardX: 1, outwardZ: 0, halfLength: 300 };
  const held = chunkOf(0);
  backend.setGhost(held, null, null, null);
  backend.placeGhost(40, 8, 60, 1);
  const drawn: Object3D | undefined = backend["ghost"];
  const parts = drawn?.children.filter((child) => !isStreetArrow(child));
  frameDrawn(backend);
  backend.setGhost(held, null, null, streetMarks([street]));
  const asksForFrame = backend.needsFrame();
  const marked: Object3D | undefined = backend["ghost"];
  const arrow = marked?.children.find(isStreetArrow);
  const [tipX, tipY, tipZ] = arrow ? farthestPoint(arrow, 0, -1) : [];

  expect({
    asksForFrame,
    sameParts: marked?.children.filter((child) => !isStreetArrow(child)),
    visible: marked?.visible,
    tipOnCentreLine: [tipX, tipY],
    tipBeyondWalkway: (tipZ ?? 0) < 60 - street.x,
  }).toEqual({
    asksForFrame: true,
    sameParts: parts,
    visible: true,
    tipOnCentreLine: [40, 17],
    tipBeyondWalkway: true,
  });
});

const OPAQUE = 255;
const TRANSLUCENT = 128;
const TWO_COLOURS_SRGB = Uint8Array.of(200, 0, 0, 0, 0, 200);

function stud(size = 4): StudPrimitiveAsset {
  return {
    mesh: {
      positions: Float32Array.of(0, 0, 0, size, 0, 0, 0, size, 0),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
      indices: Uint32Array.of(0, 1, 2),
    },
  };
}

function edgeBackend(alpha = OPAQUE): ThreeSceneBackend {
  const backend = untieredBackend(alpha);
  backend.setFarStuds([stud()]);
  return backend;
}

function partsAndStudAt(originX: number, originZ: number): ChunkInstances {
  return {
    originX,
    originZ,
    count: 2,
    partIndex: Uint16Array.of(0, 0),
    colorIndex: Uint16Array.of(0, 1),
    matrices: Float32Array.from([...IDENTITY, ...IDENTITY]),
    studs: {
      count: 1,
      primitiveIndex: Uint8Array.of(0),
      colorIndex: Uint16Array.of(0),
      matrices: Float32Array.from(IDENTITY),
    },
  };
}

function drawnMeshes(backend: ThreeSceneBackend): Mesh[] {
  const meshes: Mesh[] = [];
  const scene: Object3D = backend["scene"];
  scene.traverse((object) => {
    if (object instanceof Mesh && object.visible && edgeIdOf(object) !== 0) meshes.push(object);
  });
  return meshes;
}

function drawnEdgeIds(backend: ThreeSceneBackend): number[] {
  return drawnMeshes(backend).map(edgeIdOf);
}

const CONSIST = [0, 1, 2, 3, 4, 5, 6];
const VEHICLE_EDGE_IDS = [
  [2624768, 2626816],
  [2887040, 2889088],
  [3149312, 3151360],
  [3411584, 3413632],
  [3673856, 3675904],
  [3936128, 3938176],
  [2624768, 2626816],
].flat();
const GHOST_EDGE_IDS = [2362496, 2364544];

it.each<{ readonly tier: ChunkTier; readonly chunks: ReadonlyArray<number> }>([
  { tier: "near", chunks: [2048, 4096, 526592, 528640] },
  { tier: "mid", chunks: [2048, 4096, 526592, 528640] },
  { tier: "far", chunks: [2048, 526592] },
])(
  "tags each chunk mesh drawn at $tier by its chunk's edge slot and its ordinal at that tier, and vehicles and the ghost by theirs",
  ({ tier, chunks }) => {
    const backend = edgeBackend();
    backend.setChunk(1, partsAndStudAt(0, 0));
    backend.setChunk(2, partsAndStudAt(-CHUNK_LDU, 0));
    for (const vehicle of CONSIST) backend.setVehicle(vehicle, partsAndStudAt(0, 0));
    backend.setGhost(partsAndStudAt(0, 0));

    backend.forceTier(tier);

    expect(drawnEdgeIds(backend)).toEqual([...chunks, ...VEHICLE_EDGE_IDS, ...GHOST_EDGE_IDS]);
  },
);

it("gives a chunk the same edge ids whether its far mesh arrived before it was set, after, or while its tier deferred the rebuild", () => {
  const before = edgeBackend();
  before.forceTier("mid");
  before.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  before.setChunk(1, partsAndStudAt(0, 0));
  const after = edgeBackend();
  after.forceTier("mid");
  after.setChunk(1, partsAndStudAt(0, 0));
  after.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  const deferred = edgeBackend();
  deferred.forceTier("near");
  deferred.setChunk(1, partsAndStudAt(0, 0));
  deferred.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  deferred.forceTier("mid");

  expect([drawnEdgeIds(before), drawnEdgeIds(after), drawnEdgeIds(deferred)]).toEqual([
    [2048, 4096],
    [2048, 4096],
    [2048, 4096],
  ]);
});

function printedBackend(): ThreeSceneBackend {
  const body = triangle(20);
  const indices = Uint32Array.of(0, 1, 2);
  const printed: PartAsset = {
    ...part("printed", 20),
    mesh: {
      ...body,
      groups: [
        ...body.groups,
        { ldrawColor: RED, indices },
        { ldrawColor: TRANSLUCENT_RED, indices },
      ],
    },
  };
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [printed, part("plain", 40)], studPrimitives: [stud()] },
    colors: plasticColors(TWO_COLOURS_SRGB, Uint8Array.of(OPAQUE, OPAQUE)),
    ldrawColors: new Map([
      [RED, { srgb: 0xc80000, alpha: OPAQUE }],
      [TRANSLUCENT_RED, { srgb: 0xc80000, alpha: TRANSLUCENT }],
    ]),
  });
  return backend;
}

const PRINTED_PLAIN_AND_STUD: ChunkInstances = {
  ...partsAndStudAt(0, 0),
  partIndex: Uint16Array.of(0, 1),
};

it.each<ChunkTier | "untiered">(["untiered", "near", "mid"])(
  "gives a part's body and its opaque print one edge id at %s, and its see-through print, the next part and the studs their own",
  (tier) => {
    const backend = printedBackend();
    if (tier !== "untiered") backend.setFarStuds([stud()]);
    backend.setChunk(1, PRINTED_PLAIN_AND_STUD);

    if (tier !== "untiered") backend.forceTier(tier);

    expect(drawnEdgeIds(backend)).toEqual([2048, 2048, 4096, 6144, 8192]);
  },
);

it("gives a held part's body and its prints one edge id", () => {
  const backend = printedBackend();

  backend.setGhost(PRINTED_PLAIN_AND_STUD);

  expect(drawnEdgeIds(backend)).toEqual([2362496, 2362496, 2362496, 2364544, 2366592]);
});

const HANDED_TRANSFORMS: ReadonlyArray<ReadonlyArray<number>> = [
  IDENTITY,
  TILTED,
  [0, 0, 1, 40, 0, 1, 0, 0, -1, 0, 0, 0],
  [-1, 0, 0, 80, 0, 1, 0, 0, 0, 0, 1, 0],
  [1, 0, 0, 120, 0, 0, -1, 0, 0, -1, 0, 0],
  [0, 0.8938, 0.4478, 160, 1, 0, 0.0915, 0, -0.0817, -0.4497, 0.89, 0],
  [0.5, 0, 0, 200, 0, -2, 0, 0, 0, 0, 1, 0],
];

const HANDED_REBUILD_SHIFT_LDU = 20;

function handedChunk(shiftX = 0): ChunkInstances {
  const count = HANDED_TRANSFORMS.length;
  const matrices = Float32Array.from(
    HANDED_TRANSFORMS.flatMap((transform) =>
      transform.map((value, i) => (i === TRANSLATION_X ? value + shiftX : value)),
    ),
  );
  return {
    originX: 0,
    originZ: 0,
    count,
    partIndex: new Uint16Array(count),
    colorIndex: new Uint16Array(count),
    matrices,
    studs: {
      count,
      primitiveIndex: new Uint8Array(count),
      colorIndex: new Uint16Array(count),
      matrices,
    },
  };
}

function frontFacesOutward(geometry: BufferGeometry, matrix: Matrix4): boolean {
  const index = geometry.getIndex();
  const positions = geometry.getAttribute("position");
  const normals = geometry.getAttribute("normal");
  if (!index) throw new Error("drawn geometry has no index");
  const normalMatrix = new Matrix3().getNormalMatrix(matrix);
  for (let t = 0; t < index.count; t += 3) {
    const a = new Vector3().fromBufferAttribute(positions, index.getX(t)).applyMatrix4(matrix);
    const b = new Vector3().fromBufferAttribute(positions, index.getX(t + 1)).applyMatrix4(matrix);
    const c = new Vector3().fromBufferAttribute(positions, index.getX(t + 2)).applyMatrix4(matrix);
    const winding = b.sub(a).cross(c.sub(a));
    const normal = new Vector3()
      .fromBufferAttribute(normals, index.getX(t))
      .applyMatrix3(normalMatrix);
    if (winding.dot(normal) <= 0) return false;
  }
  return true;
}

function studMatrixOf(backend: ThreeSceneBackend, mesh: StudMesh, i: number): Matrix4 {
  const bases: StudBasisTable = backend["studBases"];
  const drawnBases = mesh.geometry.getAttribute("studBasisAndColorIndex");
  const drawnTranslations = mesh.geometry.getAttribute("studTranslations");
  const basis = studBasisIndexOf(drawnBases.getX(i)) * STUD_BASIS_FLOATS;
  const elements = Array.from(bases.columns.subarray(basis, basis + STUD_BASIS_FLOATS));
  return new Matrix4().fromArray([
    ...elements,
    drawnTranslations.getX(i),
    drawnTranslations.getY(i),
    drawnTranslations.getZ(i),
    1,
  ]);
}

function inwardInstances(backend: ThreeSceneBackend): string[] {
  const inward: string[] = [];
  for (const mesh of drawnMeshes(backend)) {
    if (mesh instanceof InstancedMesh) {
      for (let i = 0; i < mesh.count; i++) {
        const matrix = new Matrix4().fromArray(mesh.instanceMatrix.array, i * 16);
        if (!frontFacesOutward(mesh.geometry, matrix)) inward.push(`part ${i} of mesh ${mesh.id}`);
      }
    } else if (mesh instanceof StudMesh) {
      for (let i = 0; i < mesh.geometry.instanceCount; i++) {
        const matrix = studMatrixOf(backend, mesh, i);
        if (!frontFacesOutward(mesh.geometry, matrix)) inward.push(`stud ${i} of mesh ${mesh.id}`);
      }
    }
  }
  return inward;
}

it.each<ChunkTier>(["near", "mid"])(
  "draws every part and stud at the %s tier with its outer faces in front, mirrored or not, in chunks as built and as rebuilt, vehicles and the ghost",
  (tier) => {
    const backend = edgeBackend();
    backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 20) }]);
    backend.setChunk(1, handedChunk());
    backend.setVehicle(0, handedChunk());
    backend.setGhost(handedChunk());

    backend.forceTier(tier);
    const built = inwardInstances(backend);
    backend.setChunk(1, handedChunk(HANDED_REBUILD_SHIFT_LDU));

    expect(drawnMeshes(backend).length).toBeGreaterThan(0);
    expect({ built, rebuilt: inwardInstances(backend) }).toEqual({ built: [], rebuilt: [] });
  },
);

it("tiers a chunk that holds only studs, such as the far corner of a baseplate placed in the next chunk, by where its studs are", () => {
  const backend = edgeBackend();
  backend.resize(640, 480);
  const studsOnly: ChunkInstances = {
    originX: CHUNK_LDU,
    originZ: CHUNK_LDU,
    count: 0,
    partIndex: new Uint16Array(0),
    colorIndex: new Uint16Array(0),
    matrices: new Float32Array(0),
    studs: {
      count: 1,
      primitiveIndex: Uint8Array.of(0),
      colorIndex: Uint16Array.of(0),
      matrices: Float32Array.from(IDENTITY),
    },
  };
  backend.setChunk(1, studsOnly);
  const drawnStuds = () => drawnMeshes(backend).filter((mesh) => mesh instanceof StudMesh).length;

  showView(backend, CHUNK_LDU, CLOSE_EYE_LDU, CHUNK_LDU, CHUNK_LDU, 0, CHUNK_LDU + 1);
  const close = drawnStuds();
  showView(backend, CHUNK_LDU, DISTANT_EYE_LDU, CHUNK_LDU, CHUNK_LDU, 0, CHUNK_LDU + 1);

  expect({ close, distant: drawnStuds() }).toEqual({ close: 1, distant: 0 });
});

it("draws a chunk's studs while any of them could show detail, and skips them once even its nearest stud has faded flat", () => {
  const backend = edgeBackend();
  backend.resize(640, 480);
  backend.setChunk(1, partsAndStudAt(0, 0));
  const drawnStuds = () => drawnMeshes(backend).filter((mesh) => mesh instanceof StudMesh).length;
  const focalPx = 480 / (2 * Math.tan((CAMERA_FOV_DEGREES * Math.PI) / 360));
  const eyeHeightAt = (pitchPx: number) => 20 + (20 * focalPx) / pitchPx;

  showView(backend, 10, eyeHeightAt(STUD_FLAT_PITCH_PX + 0.5), 0, 10, 0, 1);
  const fading = drawnStuds();
  showView(backend, 10, eyeHeightAt(STUD_FLAT_PITCH_PX - 0.5), 0, 10, 0, 1);
  const flat = drawnStuds();

  expect({ fading, flat }).toEqual({ fading: 1, flat: 0 });
});

function distanceAt(studPitchPx: number): number {
  const focalPx = 480 / (2 * Math.tan((CAMERA_FOV_DEGREES * Math.PI) / 360));
  return (20 * focalPx) / studPitchPx;
}

function levelBackend() {
  const backend = edgeBackend();
  backend.resize(640, 480);
  return {
    backend,
    levelAt: (studPitchPx: number) => {
      showView(backend, 10, 20 + distanceAt(studPitchPx), 0, 10, 0, 1);
      return placedRecord(backend).tier;
    },
  };
}

it.each([
  { level: "near", drawnAtPx: 13, heldAtPx: 11.5 },
  { level: "mid, coming from closer", drawnAtPx: 2.5, heldAtPx: 2.2 },
  { level: "mid, coming from further", drawnAtPx: 10, heldAtPx: 11.5 },
  { level: "far", drawnAtPx: 1.5, heldAtPx: 2.2 },
])(
  "keeps a chunk between two levels at $level when it is edited or a part mesh arrives",
  ({ drawnAtPx, heldAtPx }) => {
    const { backend, levelAt } = levelBackend();
    backend.setChunk(1, partsAndStudAt(0, 0));
    const drawn = levelAt(drawnAtPx);
    const held = levelAt(heldAtPx);

    backend.setChunk(1, partsAndStudAt(0, 0));
    const edited = placedRecord(backend).tier;
    backend.setPartMeshes([
      { index: 0, level: "detailed", part: part("a", 20) },
      { index: 0, level: "far", part: part("a", 20) },
    ]);

    expect([held, edited, placedRecord(backend).tier]).toEqual([drawn, drawn, drawn]);
  },
);

it.each([
  { aboveBothPx: 13, betweenPx: 11.5 },
  { aboveBothPx: 2.5, betweenPx: 2.2 },
])(
  "first draws a chunk at $betweenPx px a stud, between two levels, at the finer one",
  ({ aboveBothPx, betweenPx }) => {
    const { backend, levelAt } = levelBackend();
    backend.setChunk(1, partsAndStudAt(0, 0));
    const finer = levelAt(aboveBothPx);
    levelAt(betweenPx);
    backend.deleteChunk(1);

    backend.setChunk(1, partsAndStudAt(0, 0));

    expect(placedRecord(backend).tier).toBe(finer);
  },
);

const CAR_REACH_LDU = 400;
const CAR_STUD_PITCHES_PX = [30, 12.5, 8, 2.5, 1.5];

function longCarAt(originX: number, originZ: number): ChunkInstances {
  return {
    ...partsAndStudAt(originX, originZ),
    matrices: Float32Array.from([...IDENTITY, ...translatedX(IDENTITY, CAR_REACH_LDU)]),
  };
}

function heightOf({ geometry }: Mesh): number {
  geometry.computeBoundingBox();
  return geometry.boundingBox?.max.y ?? 0;
}

function vehicleRecord(backend: ThreeSceneBackend, vehicle = VEHICLE): PlacedRecord {
  const vehicles: Map<number, { body: PlacedRecord }> = backend["vehicles"];
  const record = vehicles.get(vehicle);
  if (!record) throw new Error(`vehicle ${vehicle} is not placed`);
  return record.body;
}

it("draws a car at the level a chunk standing in its place would have, and at the middle one where the chunk would go to far", () => {
  const levels = CAR_STUD_PITCHES_PX.map((studPitchPx) => {
    const backend = edgeBackend();
    backend.resize(640, 480);
    showView(backend, 1_000 + 20 + distanceAt(studPitchPx), 0, -700, 1_000, 0, -700);
    backend.setChunk(1, longCarAt(1_000 - CAR_REACH_LDU, -700));
    backend.setVehicle(VEHICLE, longCarAt(0, 0));
    backend.setVehiclePose(VEHICLE, 1_000 - CAR_REACH_LDU, 0, -700, 0);
    return { car: vehicleRecord(backend).tier, chunk: placedRecord(backend).tier };
  });

  expect(new Set(levels.map(({ chunk }) => chunk)).size).toBe(3);
  const mid = levels[2]?.chunk ?? 0;
  expect(levels.map(({ car }) => car)).toEqual(levels.map(({ chunk }) => Math.min(chunk, mid)));
});

it.each([
  { turn: "yaw", yaw: Math.PI, pitch: 0 },
  { turn: "pitch", yaw: 0, pitch: Math.PI },
])("measures a car's distance to where its $turn turns it", ({ yaw, pitch }) => {
  const backend = edgeBackend();
  backend.resize(640, 480);
  showView(backend, distanceAt(9), 0, 0, 0, 0, 0);
  backend.setVehicle(VEHICLE, longCarAt(0, 0));
  backend.setVehiclePose(VEHICLE, 0, 0, 0, yaw, pitch);
  const turnedAway = vehicleRecord(backend).tier;

  backend.setVehiclePose(VEHICLE, 0, 0, 0, 0);

  expect(vehicleRecord(backend).tier).toBeLessThan(turnedAway);
});

it("changes a car's level as it drives away and back while the view stands still", () => {
  const backend = edgeBackend();
  backend.resize(640, 480);
  showView(backend, distanceAt(30), 0, 0, 0, 0, 0);
  backend.setVehicle(VEHICLE, partsAndStudAt(0, 0));
  const levelAt = (x: number) => {
    backend.setVehiclePose(VEHICLE, x, 0, 0, 0);
    return vehicleRecord(backend).tier;
  };

  const [near, away, back] = [levelAt(0), levelAt(-distanceAt(9)), levelAt(0)];

  expect(away).toBeGreaterThan(near);
  expect(back).toBe(near);
});

it.each([
  { level: "near", drawnAtPx: 13 },
  { level: "the middle one", drawnAtPx: 10 },
])("keeps a car between two levels at $level when a part mesh arrives", ({ drawnAtPx }) => {
  const backend = edgeBackend();
  backend.resize(640, 480);
  backend.setVehicle(VEHICLE, partsAndStudAt(0, 0));
  const levelAt = (studPitchPx: number) => {
    showView(backend, distanceAt(studPitchPx), 0, 0, 0, 0, 0);
    return vehicleRecord(backend).tier;
  };
  const drawn = levelAt(drawnAtPx);
  const held = levelAt(11.5);

  backend.setPartMeshes([
    { index: 0, level: "detailed", part: part("a", 20) },
    { index: 0, level: "far", part: part("a", 20) },
  ]);

  expect([held, vehicleRecord(backend).tier]).toEqual([drawn, drawn]);
});

it("draws a car's far part mesh once it moves away, though the mesh arrived while the car was near", () => {
  const backend = edgeBackend();
  backend.setVehicle(VEHICLE, partsAndStudAt(0, 0));
  const drawnAt = (tier: ChunkTier) => {
    backend.forceTier(tier);
    const [row] = vehicleMeshes(backend);
    if (!row) throw new Error("the vehicle draws nothing");
    return { row, height: heightOf(row) };
  };
  const before = drawnAt("near");
  backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);

  const whileNear = drawnAt("near");
  const away = drawnAt("mid");
  const back = drawnAt("near");

  expect(whileNear.row).toBe(before.row);
  expect([away.height, back.height]).toEqual([40, before.height]);
});

it("keeps edge ids when colours are appended, and refuses colours that change which colours share an look slot", () => {
  const backend = edgeBackend();
  backend.forceTier("near");
  backend.setChunk(1, partsAndStudAt(0, 0));
  backend.setColors(
    plasticColors(
      Uint8Array.of(...TWO_COLOURS_SRGB, 0, 200, 0),
      Uint8Array.of(OPAQUE, OPAQUE, TRANSLUCENT),
    ),
    new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  );
  const meshes = drawnMeshes(backend).map((mesh) => mesh.id);

  expect(drawnEdgeIds(backend)).toEqual([2048, 4096]);
  expect(() =>
    backend.setColors(
      plasticColors(TWO_COLOURS_SRGB, Uint8Array.of(OPAQUE, TRANSLUCENT)),
      new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
    ),
  ).toThrow("setColors may only append colours");
  expect(drawnMeshes(backend).map((mesh) => mesh.id)).toEqual(meshes);
});

const WEST_CHUNK_KEY = 35184367894528;
const MIDDLE_CHUNK_KEY = 35184376283136;
const EAST_CHUNK_KEY = 35184384671744;

function chunkKeysInSceneOrder(backend: ThreeSceneBackend): number[] {
  const scene: Object3D = backend["scene"];
  const chunks: Map<number, { readonly group: Object3D }> = backend["chunks"];
  const keyOfGroup = new Map(Array.from(chunks, ([key, record]) => [record.group, key]));
  const keys: number[] = [];
  scene.traverse((object) => {
    const key = keyOfGroup.get(object);
    if (key !== undefined) keys.push(key);
  });
  return keys;
}

const PLASTIC_RED = 0;
const CHROME_SILVER = 1;
const GLOW = 2;
const SPECKLE_COPPER = 3;
const FINISHED_SRGB = Uint8Array.of(0xb4, 0, 0, 0xce, 0xce, 0xce, 0xe0, 0xff, 0xb0, 0, 0, 0);
const COPPER_GRAIN_SRGB = [0xab, 0x60, 0x38] as const;
const COPPER_GRAIN_FRACTION = 0.4;
const GLOW_LUMINANCE = 15;

function finishedPaletteBackend(): ThreeSceneBackend {
  const colors = plasticColors(FINISHED_SRGB, Uint8Array.of(OPAQUE, OPAQUE, OPAQUE, OPAQUE));
  colors.finish[CHROME_SILVER] = finishIndexOf("chrome");
  colors.luminance[GLOW] = GLOW_LUMINANCE;
  colors.grainSrgb.set(COPPER_GRAIN_SRGB, SPECKLE_COPPER * COPPER_GRAIN_SRGB.length);
  colors.grainFraction[SPECKLE_COPPER] = COPPER_GRAIN_FRACTION;
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [part("a", 20)], studPrimitives: [stud()] },
    colors,
    ldrawColors: new Map([[RED, { srgb: 0xb40000, alpha: OPAQUE }]]),
  });
  backend.forceTier("near");
  return backend;
}

function coloured(colorIndex: Uint16Array): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: colorIndex.length,
    partIndex: new Uint16Array(colorIndex.length),
    colorIndex,
    matrices: Float32Array.from(Array.from(colorIndex, () => IDENTITY).flat()),
    studs: NO_STUDS,
  };
}

function finishedBackend(): ThreeSceneBackend {
  const backend = finishedPaletteBackend();
  backend.setChunk(1, coloured(Uint16Array.of(PLASTIC_RED, CHROME_SILVER, GLOW, SPECKLE_COPPER)));
  return backend;
}

function linearOf(srgb: ReadonlyArray<number>): ReadonlyArray<number> {
  const color = new Color().setRGB(
    (srgb[0] ?? 0) / 255,
    (srgb[1] ?? 0) / 255,
    (srgb[2] ?? 0) / 255,
    SRGBColorSpace,
  );
  return [color.r, color.g, color.b];
}

it("draws each finish apart from plastic of the same alpha, in its look, glows a colour with luminance and mixes a speckle's grain into its colour", () => {
  const bodies = drawnMeshes(finishedBackend()).filter(
    (mesh): mesh is InstancedMesh => mesh instanceof InstancedMesh && mesh.instanceColor !== null,
  );
  const drawn = bodies.flatMap((mesh) => {
    const material = mesh.material as MeshStandardNodeMaterial;
    const colors = mesh.instanceColor?.array ?? [];
    return Array.from({ length: mesh.count }, (_, i) => ({
      color: Array.from(colors.slice(i * 3, i * 3 + 3), (c) => +c.toFixed(6)),
      metalness: material.metalness,
      roughness: material.roughness,
      glows: material.emissiveNode !== null,
      material: material.id,
    }));
  });
  const chrome = drawn.find(({ metalness }) => metalness === FINISH_LOOKS.chrome.metalness);
  const speckle = linearOf(COPPER_GRAIN_SRGB).map((c) => +(c * COPPER_GRAIN_FRACTION).toFixed(6));

  expect({
    instances: drawn.length,
    chrome: chrome && { metalness: chrome.metalness, roughness: chrome.roughness },
    plasticMetalness: drawn.filter(({ metalness }) => metalness === 0).length,
    glowing: drawn.filter(({ glows }) => glows).length,
    chromeShares: drawn.filter(({ material }) => material === chrome?.material).length,
    speckle: drawn.some(({ color }) => color.join() === speckle.join()),
  }).toEqual({
    instances: 4,
    chrome: { metalness: FINISH_LOOKS.chrome.metalness, roughness: FINISH_LOOKS.chrome.roughness },
    plasticMetalness: 3,
    glowing: 1,
    chromeShares: 1,
    speckle: true,
  });
});

function ghostEmissiveTerms(backend: ThreeSceneBackend): string[] {
  const ghost: Object3D | undefined = backend["ghost"];
  const glowTexture = backend["studLookups"].linearGlowTexture.value;
  const stageShown = backend["ground"]["tableShown"];
  const terms = new Set<string>();
  const parts = (ghost?.children ?? []).filter(
    (child) => child !== backend["ghostOutline"] && child !== backend["ghostFootprint"],
  );
  for (const child of parts) {
    child.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      const materials: ReadonlyArray<MeshStandardNodeMaterial> = [object.material].flat();
      for (const material of materials) {
        const nodes: Node[] = [];
        material.emissiveNode?.traverse((node) => nodes.push(node));
        const glows = nodes.some((node) => "value" in node && node.value === glowTexture);
        const tints = nodes.includes(stageShown);
        terms.add(
          `${glows ? "glows" : "no glow"}, ${tints ? "amber past the stage" : "no stage tint"}`,
        );
      }
    });
  }
  return [...terms].toSorted();
}

it("keeps a held glow-in-the-dark part's glow in the ghost's emissive term and mixes the past-the-stage amber over it, as it does over a plain part", () => {
  const backend = finishedPaletteBackend();
  backend.setGhost(coloured(Uint16Array.of(PLASTIC_RED, GLOW)));

  expect(ghostEmissiveTerms(backend)).toEqual([
    "glows, amber past the stage",
    "no glow, amber past the stage",
  ]);
});

function stageAmberFactors(emissive: Node | null, stageShown: Node): Node[] {
  const found: Node[] = [];
  emissive?.traverse((node) => {
    if (!(node instanceof MathNode) || node.method !== "mix" || !node.cNode) return;
    const factors: Node[] = [];
    node.cNode.traverse((factor) => factors.push(factor));
    if (factors.includes(stageShown)) found.push(...factors);
  });
  return found;
}

interface InstanceAmber {
  readonly color: number;
  readonly kind: "part" | "stud";
  readonly amber: boolean;
}

function ghostInstanceAmber(backend: ThreeSceneBackend): InstanceAmber[] {
  const ghost: Object3D | undefined = backend["ghost"];
  const stageShown = backend["ground"]["tableShown"];
  const reads: InstanceAmber[] = [];
  ghost?.traverse((object) => {
    const onStud = object instanceof StudMesh;
    if (!onStud && !(object instanceof ColorIndexedMesh)) return;
    const factors = [object.material]
      .flat()
      .flatMap((material) =>
        material instanceof MeshStandardNodeMaterial
          ? stageAmberFactors(material.emissiveNode, stageShown)
          : [],
      );
    let shared = factors.length > 0 ? 1 : 0;
    for (const factor of factors) {
      if (factor instanceof UniformNode && typeof factor.value === "number") shared *= factor.value;
    }
    const perPiece = factors.some(
      (factor) => "property" in factor && factor.property === "userData.pieceStageAmber",
    );
    const pieceAmber: unknown = object.userData["pieceStageAmber"];
    const pieceValues = pieceAmber instanceof InstancedBufferAttribute ? pieceAmber.array : null;
    const colors = onStud
      ? Array.from(
          object.studBasisAndColorIndex.array,
          (packed) => packed >>> STUD_COLOR_INDEX_SHIFT,
        )
      : Array.from(object.instanceColorIndex.array);
    colors.forEach((color, i) => {
      const piece = perPiece ? (pieceValues?.[i] ?? 0) : 1;
      reads.push({ color, kind: onStud ? "stud" : "part", amber: shared * piece > 0 });
    });
  });
  return reads;
}

function ghostStageAmber(backend: ThreeSceneBackend): string[] {
  const reads = ghostInstanceAmber(backend).map(({ amber }) =>
    amber ? "amber past the stage" : "no amber",
  );
  return [...new Set(reads)].toSorted();
}

function stagedPaletteBackend(): ThreeSceneBackend {
  const backend = finishedPaletteBackend();
  backend.setGround({
    topYLdu: 0,
    floorYLdu: -800,
    grid: true,
    table: { minX: -100, minZ: -100, maxX: 100, maxZ: 100 },
  });
  return backend;
}

it("never mixes the past-the-stage amber into a refused ghost, on any of its parts, while a fitting or warned ghost past the stage still takes it", () => {
  const backend = stagedPaletteBackend();
  backend.setGhost(coloured(Uint16Array.of(PLASTIC_RED, GLOW)));
  backend.placeGhost(160, 0, 0, 0);
  const amberWhen = (tone: "fits" | "warns" | "refused") => {
    backend.setGhostVerdict({ tone, hit: null, precise: false, blockers: [] });
    return ghostStageAmber(backend);
  };

  expect({
    fits: amberWhen("fits"),
    warns: amberWhen("warns"),
    refused: amberWhen("refused"),
    fitsAgain: amberWhen("fits"),
  }).toEqual({
    fits: ["amber past the stage"],
    warns: ["amber past the stage"],
    refused: ["no amber"],
    fitsAgain: ["amber past the stage"],
  });
});

const COLOR_NAMES = new Map([
  [PLASTIC_RED, "red"],
  [CHROME_SILVER, "chrome"],
  [GLOW, "glow"],
]);

function ghostAmberText(backend: ThreeSceneBackend): string[] {
  return ghostInstanceAmber(backend)
    .map(
      ({ color, kind, amber }) =>
        `${COLOR_NAMES.get(color)} ${kind}: ${amber ? "amber" : "no amber"}`,
    )
    .toSorted();
}

function dragPreview(colorIndex: Uint16Array): ChunkInstances {
  return {
    ...coloured(colorIndex),
    studs: {
      count: colorIndex.length,
      primitiveIndex: new Uint8Array(colorIndex.length),
      colorIndex,
      matrices: Float32Array.from(Array.from(colorIndex, () => IDENTITY).flat()),
    },
  };
}

it("leaves the past-the-stage amber off each refused piece of a track drag, its studs too, and keeps it on the pieces that lay and the ones that warn, whatever their colours, while the drag sends no verdict", () => {
  const backend = stagedPaletteBackend();
  const marks = Uint8Array.of(GHOST_PART_REFUSED, GHOST_PART_PLAIN, GHOST_PART_WARNED);
  const dragged = (refused: number, lays: number, warns: number) => {
    backend.setGhost(dragPreview(Uint16Array.of(refused, lays, warns)), null, {
      sprites: [],
      parts: marks,
      studs: marks,
    });
    backend.placeGhost(160, 0, 0, 0);
    backend.setGhostVerdict(null);
    return ghostAmberText(backend);
  };

  expect({
    redRefused: dragged(PLASTIC_RED, GLOW, CHROME_SILVER),
    chromeRefused: dragged(CHROME_SILVER, PLASTIC_RED, GLOW),
  }).toEqual({
    redRefused: [
      "chrome part: amber",
      "chrome stud: amber",
      "glow part: amber",
      "glow stud: amber",
      "red part: no amber",
      "red stud: no amber",
    ],
    chromeRefused: [
      "chrome part: no amber",
      "chrome stud: no amber",
      "glow part: amber",
      "glow stud: amber",
      "red part: amber",
      "red stud: amber",
    ],
  });
});

it("leaves the past-the-stage amber off a refused piece's stud by the stud's own mark when the studs don't follow the part order, and keeps it on the rest", () => {
  const backend = stagedPaletteBackend();
  const studColors = Uint16Array.of(GLOW, CHROME_SILVER, PLASTIC_RED);
  backend.setGhost(
    {
      ...coloured(Uint16Array.of(PLASTIC_RED, GLOW, CHROME_SILVER)),
      studs: {
        count: studColors.length,
        primitiveIndex: new Uint8Array(studColors.length),
        colorIndex: studColors,
        matrices: Float32Array.from(Array.from(studColors, () => IDENTITY).flat()),
      },
    },
    null,
    {
      sprites: [],
      parts: Uint8Array.of(GHOST_PART_REFUSED, GHOST_PART_PLAIN, GHOST_PART_WARNED),
      studs: Uint8Array.of(GHOST_PART_PLAIN, GHOST_PART_WARNED, GHOST_PART_REFUSED),
    },
  );
  backend.placeGhost(160, 0, 0, 0);
  backend.setGhostVerdict(null);

  expect(ghostAmberText(backend)).toEqual([
    "chrome part: amber",
    "chrome stud: amber",
    "glow part: amber",
    "glow stud: amber",
    "red part: no amber",
    "red stud: no amber",
  ]);
});

it("keeps chunk groups in chunk-key order whatever order they were built and rebuilt in", () => {
  const rebuiltOnArrival = edgeBackend();
  rebuiltOnArrival.forceTier("mid");
  rebuiltOnArrival.setChunk(MIDDLE_CHUNK_KEY, partsAndStudAt(0, 0));
  rebuiltOnArrival.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  rebuiltOnArrival.setChunk(WEST_CHUNK_KEY, partsAndStudAt(-CHUNK_LDU, 0));
  rebuiltOnArrival.setChunk(EAST_CHUNK_KEY, partsAndStudAt(CHUNK_LDU, 0));
  const rebuiltOnTierChange = edgeBackend();
  rebuiltOnTierChange.forceTier("near");
  rebuiltOnTierChange.setChunk(EAST_CHUNK_KEY, partsAndStudAt(CHUNK_LDU, 0));
  rebuiltOnTierChange.setChunk(WEST_CHUNK_KEY, partsAndStudAt(-CHUNK_LDU, 0));
  rebuiltOnTierChange.setChunk(MIDDLE_CHUNK_KEY, partsAndStudAt(0, 0));
  rebuiltOnTierChange.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  rebuiltOnTierChange.forceTier("mid");

  expect([
    chunkKeysInSceneOrder(rebuiltOnArrival),
    chunkKeysInSceneOrder(rebuiltOnTierChange),
  ]).toEqual([
    [WEST_CHUNK_KEY, MIDDLE_CHUNK_KEY, EAST_CHUNK_KEY],
    [WEST_CHUNK_KEY, MIDDLE_CHUNK_KEY, EAST_CHUNK_KEY],
  ]);
});

function worldBox(minX: number, minZ: number, size: number): WorldBox {
  return { minX, minY: 0, minZ, maxX: minX + size, maxY: 24, maxZ: minZ + size };
}

function room(minX: number): PlanOverlay {
  return {
    room: worldBox(minX, 0, 1280),
    floors: [worldBox(minX, 0, 1280)],
    tables: [{ ...worldBox(minX, 0, 640), srgb: null }],
    obstacles: [],
    markers: [],
    aisles: [],
    active: true,
  };
}

function planMeshes(backend: ThreeSceneBackend): Mesh[] {
  const group: Object3D = backend["planOverlayGroup"];
  const meshes: Mesh[] = [];
  group.traverse((child) => {
    if (child instanceof Mesh) meshes.push(child);
  });
  return meshes;
}

function rowOfTables(count: number, colors: number): PlanOverlay {
  const tables = Array.from({ length: count }, (_, at) => ({
    ...worldBox(at * 640 + (at % 2) * 7, (at % 3) * 11, 640),
    srgb: [0xb58b5a, 0x6a8f4e, 0x8a4b6b][at % colors] ?? null,
  }));
  return { ...room(0), floors: [], tables };
}

it("draws a plan's tables in one body, one shadow, one rim and one top per table colour, however many tables it has", () => {
  const backend = edgeBackend();
  backend.setPlanOverlays([{ ...room(0), floors: [], tables: [] }]);
  const without = planMeshes(backend).length;
  const counts = [
    rowOfTables(1, 1),
    rowOfTables(40, 1),
    rowOfTables(40, 2),
    rowOfTables(17, 3),
  ].map((overlay) => {
    backend.setPlanOverlays([overlay]);
    return planMeshes(backend).length - without;
  });
  expect(counts).toEqual([4, 4, 5, 6]);
});

it("shades the stage only beside a plan table, never under the table or a table next to it", () => {
  const backend = edgeBackend();
  const overlay = rowOfTables(9, 2);
  backend.setPlanOverlays([overlay]);
  const shadow = planMeshes(backend).find((mesh) => {
    const material = mesh.material;
    return !Array.isArray(material) && material.depthTest && !material.depthWrite;
  });
  const shadowMaterial = shadow && !Array.isArray(shadow.material) ? shadow.material : null;
  const position = shadow?.geometry.getAttribute("position");
  const inside: string[] = [];
  const index = shadow?.geometry.getIndex();
  const corners = index ? index.count : (position?.count ?? 0);
  if (position && shadow) {
    for (let c = 0; c < corners; c += 3) {
      const at = (k: number) => (index ? index.getX(c + k) : c + k);
      const xs = [0, 1, 2].map((k) => position.getX(at(k)) + overlay.room.minX);
      const zs = [0, 1, 2].map((k) => position.getZ(at(k)) + overlay.room.minZ);
      const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const mz = (Math.min(...zs) + Math.max(...zs)) / 2;
      for (const table of overlay.tables)
        if (mx > table.minX && mx < table.maxX && mz > table.minZ && mz < table.maxZ)
          inside.push(`${mx},${mz}`);
    }
  }
  expect({
    shaded: corners > 0,
    depthTest: shadowMaterial?.depthTest ?? null,
    depthWrite: shadowMaterial?.depthWrite ?? null,
    transparent: shadowMaterial?.transparent ?? null,
    followsGround: (shadowMaterial as MeshBasicNodeMaterial | null)?.colorNode != null,
    inside,
  }).toEqual({
    shaded: true,
    depthTest: true,
    depthWrite: false,
    transparent: false,
    followsGround: true,
    inside: [],
  });
});

it("leaves out the outline along an edge two plan tables share", () => {
  const backend = edgeBackend();
  const shared = (gap: number) => {
    const left = { ...worldBox(0, 0, 640), srgb: null };
    const right = { ...worldBox(640 + gap, 0, 640), srgb: null };
    backend.setPlanOverlays([{ ...room(0), floors: [], tables: [left, right] }]);
    let segments = 0;
    const group: Object3D = backend["planOverlayGroup"];
    group.traverse((child) => {
      if (child.type === "LineSegments" && child.renderOrder > 0) {
        segments += (child as LineSegments).geometry.getAttribute("position").count / 2;
      }
    });
    return segments;
  };
  expect([shared(0), shared(40)]).toEqual([6, 8]);
});

const FAR_MODEL: FarModelPlacement = {
  modelIndex: 0,
  originX: 0,
  originZ: 0,
  matrix: Float32Array.from(IDENTITY),
  chunkKeys: [MIDDLE_CHUNK_KEY],
};

function containerContents(backend: ThreeSceneBackend): Array<Array<number | string>> {
  const scene: Object3D = backend["scene"];
  const chunks: Map<number, { readonly group: Object3D }> = backend["chunks"];
  const farModels: Map<number, { readonly group: Object3D }> = backend["farModelNodes"];
  const vehicles: Map<number, { readonly group: Object3D }> = backend["vehicles"];
  const ghost: Object3D | undefined = backend["ghost"];
  const floor: Object3D = backend["ground"]["floor"];
  const table: Object3D = backend["ground"]["table"];
  const extent: Object3D = backend["ground"]["extent"];
  const labels = new Map<Object3D, number | string>([
    [floor, "floor"],
    [table, "table"],
    [extent, "extent"],
  ]);
  for (const [key, record] of chunks) labels.set(record.group, key);
  for (const [id, node] of farModels) labels.set(node.group, `far model ${id}`);
  for (const [id, record] of vehicles) labels.set(record.group, `vehicle ${id}`);
  if (ghost) labels.set(ghost, "ghost");
  const overlayRoot: Object3D = backend["overlayRoot"];
  const liveRoot: Object3D = backend["liveRoot"];
  return scene.children
    .flatMap((child) => (child === overlayRoot ? overlayRoot.children : [child]))
    .flatMap((child) => (child === liveRoot ? liveRoot.children : [child]))
    .map((container) =>
      container.children.map(
        (child) =>
          labels.get(child) ??
          (container === backend["hoverGroup"] && !child.visible
            ? `hidden at x ${child.position.x}`
            : `at x ${child.position.x}`),
      ),
    );
}

it("outlines every selected box with a wide white halo under a narrower selection-blue core, never in the open-join amber", () => {
  const backend = edgeBackend();
  backend.setSelectionBoxes([worldBox(0, 0, 20), worldBox(100, 0, 20)]);
  const selection: Object3D = backend["selectionGroup"];
  const strokes = selection.children.map((holder) =>
    holder.children
      .filter((stroke): stroke is Mesh => stroke instanceof Mesh)
      .toSorted((a, b) => a.renderOrder - b.renderOrder)
      .map((stroke) => {
        const { material } = stroke;
        if (!(material instanceof Line2NodeMaterial)) throw new Error("not a wide line");
        return { srgb: material.color.getHex().toString(16), widthPx: material.linewidth };
      }),
  );
  const halo = { srgb: CUE_SELECTION_HALO_SRGB.toString(16), widthPx: 5 };
  const core = { srgb: CUE_SELECTION_SRGB.toString(16), widthPx: 2.5 };

  expect(strokes).toEqual([
    [halo, core],
    [halo, core],
  ]);
  expect(strokes.flat().some(({ srgb }) => srgb === CUE_OPEN_SRGB.toString(16))).toBe(false);
});

function instancesOf(mesh: Mesh): number {
  return mesh.geometry instanceof InstancedBufferGeometry ? mesh.geometry.instanceCount : 0;
}

it("in the 2D plan, fills and outlines every selected box's own footprint rather than one box around them all", () => {
  const backend = edgeBackend();
  const boxes = [worldBox(0, 0, 20), worldBox(100, 0, 20), worldBox(700, 40, 60)];
  const selection: PlanSelection = backend["planSelection"];
  selection.show(true);
  backend.setSelectionBoxes(boxes);
  const overlay: Object3D = selection.group;
  const [fill, halo, core] = overlay.children;
  if (!(fill instanceof Mesh) || !(halo instanceof Mesh) || !(core instanceof Mesh)) {
    throw new Error("no plan selection meshes");
  }
  const rects = fill.geometry.getAttribute("selectionBox");
  const footprints = boxes.map((_, i) => [
    rects.getX(i) + overlay.position.x,
    rects.getY(i) + overlay.position.z,
    rects.getZ(i) + overlay.position.x,
    rects.getW(i) + overlay.position.z,
  ]);

  expect({
    footprints,
    haloEdges: instancesOf(halo),
    coreEdges: instancesOf(core),
    coreOverHalo: core.renderOrder > halo.renderOrder && halo.renderOrder > fill.renderOrder,
  }).toEqual({
    footprints: boxes.map((box) => [box.minX, box.minZ, box.maxX, box.maxZ]),
    haloEdges: 12,
    coreEdges: 12,
    coreOverHalo: true,
  });
  backend.setSelectionBoxes([]);
  expect([fill.visible, halo.visible, core.visible]).toEqual([false, false, false]);
});

it("past a dozen selected items draws one outline round them all with each item's footprint at its own base, in 3D and in the 2D plan, and goes back to one outline each for a few", () => {
  const backend = edgeBackend();
  const many = Array.from({ length: 13 }, (_, i) => worldBox(i * 100, i, 20));
  const selection: PlanSelection = backend["planSelection"];
  const drawn = () => {
    const [fill, halo] = selection.group.children;
    if (!(fill instanceof Mesh) || !(halo instanceof Mesh)) throw new Error("no selection meshes");
    return {
      boxesIn3d: backend["selectionGroup"].children.length,
      footprints: selection.group.visible && fill.visible ? instancesOf(fill) : 0,
      planEdges: selection.group.visible && halo.visible ? instancesOf(halo) : 0,
    };
  };
  backend.setSelectionBoxes(many);
  const in3d = drawn();
  const [outline] = backend["selectionGroup"].children;
  const width = outline?.scale.x;
  selection.show(true);
  const inPlan = drawn();
  selection.show(false);
  backend.setSelectionBoxes(many.slice(0, 2));

  expect({ in3d, width, inPlan, few: drawn() }).toEqual({
    in3d: { boxesIn3d: 1, footprints: 13, planEdges: 0 },
    width: (many[12]?.maxX ?? 0) - (many[0]?.minX ?? 0),
    inPlan: { boxesIn3d: 1, footprints: 13, planEdges: 4 },
    few: { boxesIn3d: 2, footprints: 0, planEdges: 0 },
  });
});

it("keeps every holder under its own container, and the scene's direct children unchanged, through repeated updates", () => {
  const backend = edgeBackend();
  const model = partsAndStudAt(0, 0);
  backend.setChunk(MIDDLE_CHUNK_KEY, model);
  backend.setFarModel(7, FAR_MODEL);
  backend.setFarModel(7, FAR_MODEL);
  backend.setFarModel(9, FAR_MODEL);
  backend.setVehicle(3, model);
  backend.setVehicle(0, model);
  backend.setVehicle(0, model);
  backend.setGhost(model);
  backend.setGhost(model);
  backend.setPlanOverlays([room(0), room(1280)]);
  backend.setPlanOverlays([room(1280), room(0)]);
  backend.setIssueBoxes([worldBox(0, 0, 20), worldBox(100, 0, 20), worldBox(200, 0, 20)]);
  backend.setIssueBoxes([worldBox(200, 0, 20), worldBox(0, 0, 20)]);
  backend.setSelectionBoxes([worldBox(300, 0, 20)]);
  backend.setSelectionBoxes([worldBox(400, 0, 20), worldBox(500, 0, 20)]);
  const refused = { tone: "refused", hit: null, precise: false } as const;
  backend.setGhostVerdict({ ...refused, blockers: [worldBox(600, 0, 20), worldBox(700, 0, 20)] });
  backend.setGhostVerdict({ ...refused, blockers: [worldBox(700, 0, 20)] });
  backend.setHoverBoxes([worldBox(600, 0, 20), worldBox(800, 0, 20)]);
  backend.setHoverBoxes([worldBox(700, 0, 20)]);
  const beforePalette = containerContents(backend);
  backend.setPalette(palette([part("a", 20)]));

  expect([beforePalette, containerContents(backend)]).toEqual([
    [
      [MIDDLE_CHUNK_KEY],
      ["far model 7", "far model 9"],
      ["vehicle 0", "vehicle 3"],
      ["ghost"],
      ["at x 210", "at x 10"],
      ["at x 710"],
      ["at x 410", "at x 510"],
      ["at x 710", "hidden at x 810"],
      ["at x 1280", "at x 0"],
      ["floor", "table", "extent"],
    ],
    [
      [],
      [],
      [],
      [],
      ["at x 210", "at x 10"],
      ["at x 710"],
      ["at x 410", "at x 510"],
      ["at x 710", "hidden at x 810"],
      ["at x 1280", "at x 0"],
      ["floor", "table", "extent"],
    ],
  ]);
});

it("lets the renderer release both strokes of every selection box, and every issue box and far model mesh, it drops, over repeatedly selecting three models then one and moving, and leaves the ones still shown, and what they share, drawing", () => {
  const backend = edgeBackend();
  backend.setFarModelMesh(0, {
    ...triangle(80),
    groups: [{ ldrawColor: RED, indices: Uint32Array.of(0, 1, 2) }],
  });
  const threeModels = [worldBox(0, 0, 20), worldBox(40, 0, 20), worldBox(80, 0, 20)];
  const oneModel = threeModels.slice(0, 1);
  backend.setFarModel(9, FAR_MODEL);
  backend.setSelectionBoxes(oneModel);
  backend.setIssueBoxes([worldBox(100, 0, 20)]);
  const scene: Object3D = backend["scene"];
  const stillShown = renderablesUnder(scene);
  const stillDrawn = drawState(stillShown);
  const watch = new DisposeWatch();
  watch.watch(stillShown);

  for (let cycle = 0; cycle < CYCLES; cycle++) {
    backend.setSelectionBoxes(threeModels);
    backend.setIssueBoxes([worldBox(100, 0, 20), worldBox(140, 0, 20)]);
    backend.setFarModel(7, { ...FAR_MODEL, originX: cycle * CHUNK_LDU });
    watch.watch(renderablesUnder(scene));
    backend.setSelectionBoxes(oneModel);
    backend.setIssueBoxes([worldBox(100, 0, 20)]);
  }
  backend.setFarModel(7, null);
  const dropped = watch.dropped(renderablesUnder(scene));

  expect({
    droppedUndisposed: dropped.kept,
    droppedDisposed: dropped.disposedByType,
    stillShown: drawState(stillShown),
    stillShownDisposed: watch.disposedAmong(stillShown),
  }).toEqual({
    droppedUndisposed: 0,
    droppedDisposed: {
      LineSegments2: CYCLES * (threeModels.length - oneModel.length) * HALO_AND_CORE_STROKES,
      LineSegments: CYCLES,
      Mesh: CYCLES,
    },
    stillShown: stillDrawn,
    stillShownDisposed: [],
  });
});

function settlingBackend() {
  vi.useFakeTimers({ toFake: ["performance"] });
  const backend = new ThreeSceneBackend();
  backend.resize(640, 480);
  const z = CHUNK_LDU / 2;
  const viewFrom = (x: number): void => showView(backend, x, VIEW_EYE_HEIGHT_LDU, z, x, 0, z + 1);
  const rebasedChunks = (): ReadonlyArray<readonly [number, number]> =>
    backend.rebaseLog().map(({ chunkX, chunkZ }) => [chunkX, chunkZ] as const);
  return { backend, viewFrom, rebasedChunks };
}

describe("the render origin", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for no frame while the eye has just moved, then for one once it has been still for the settle time in another chunk, leaving the move of the origin to that frame", () => {
    const { backend, viewFrom, rebasedChunks } = settlingBackend();
    viewFrom(CHUNK_LDU / 2);
    viewFrom(CHUNK_LDU + CHUNK_LDU / 2);
    frameDrawn(backend);
    const frameWhileMoving = backend.needsFrame();

    vi.advanceTimersByTime(WELL_PAST_SETTLE_MS);

    expect({
      frameWhileMoving,
      frameOnceStill: backend.needsFrame(),
      rebased: rebasedChunks(),
    }).toEqual({
      frameWhileMoving: false,
      frameOnceStill: true,
      rebased: [[0, 0]],
    });
  });

  it("keeps the render origin at the point in view while switching between 3D and the 2D plan", () => {
    const { backend, rebasedChunks } = settlingBackend();
    const target = 20 * CHUNK_LDU + CHUNK_LDU / 2;
    for (const plan of [PERSPECTIVE_VIEW, TABLE_PLAN_HALF_HEIGHT_LDU, PERSPECTIVE_VIEW]) {
      const eyeZ = plan === PERSPECTIVE_VIEW ? target + 30 * CHUNK_LDU : target + 1;
      showView(backend, target, VIEW_EYE_HEIGHT_LDU, eyeZ, target, 0, target, plan);
      vi.advanceTimersByTime(WELL_PAST_SETTLE_MS);
      backend["settleIfDue"]();
    }

    expect(rebasedChunks()).toEqual([[20, 20]]);
  });

  it("asks for no frame when the eye is back in the origin's chunk by the settle time", () => {
    const { backend, viewFrom, rebasedChunks } = settlingBackend();
    viewFrom(CHUNK_LDU / 2);
    viewFrom(CHUNK_LDU + CHUNK_LDU / 2);
    viewFrom(CHUNK_LDU / 4);
    frameDrawn(backend);

    vi.advanceTimersByTime(WELL_PAST_SETTLE_MS);

    expect({ frame: backend.needsFrame(), rebased: rebasedChunks() }).toEqual({
      frame: false,
      rebased: [[0, 0]],
    });
  });
});

interface GhostLooks {
  readonly body: ReadonlyArray<string>;
  readonly hatched: boolean;
  readonly footprint: string | null;
}

function ghostLooks(backend: ThreeSceneBackend): GhostLooks {
  const ghost: Object3D | undefined = backend["ghost"];
  const body = new Set<string>();
  ghost?.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    for (const material of [object.material].flat()) {
      if (material instanceof Line2NodeMaterial || !("emissive" in material)) continue;
      const lit = material as MeshStandardNodeMaterial;
      body.add(`${lit.color.getHexString()} ${lit.emissive.getHexString()}`);
    }
  });
  const footprint: Object3D | null = backend["ghostFootprint"];
  const strokes: { readonly coreSrgb: number } = backend["ghostStrokes"];
  return {
    body: [...body],
    hatched: backend["ghostHatch"].value === 1,
    footprint: footprint?.visible ? strokes.coreSrgb.toString(16) : null,
  };
}

function ghostHitShown(backend: ThreeSceneBackend) {
  const hit: Mesh = backend["ghostHit"];
  if (!hit.visible) return null;
  return {
    x: hit.position.x,
    y: hit.position.y,
    z: hit.position.z,
    size: [hit.scale.x, hit.scale.y, hit.scale.z],
  };
}

const HIT_CELL: WorldBox = { minX: 320, minY: 8, minZ: -140, maxX: 340, maxY: 24, maxZ: -120 };

function ghostBackend(): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette([part("a", 20)]));
  return backend;
}

function ghostLooksAfter(steps: (backend: ThreeSceneBackend) => void): GhostLooks {
  const backend = ghostBackend();
  steps(backend);
  return ghostLooks(backend);
}

it("shows the ghost in its own colours with its footprint outlined in the verdict's ink, glows amber without a hatch when placeable with a warning, washes red and hatches it when refused, whichever came first, and clears it all when the verdict clears", () => {
  const plain = ghostLooksAfter((backend) => backend.setGhost(chunkOf(0)));
  const fits = ghostLooksAfter((backend) => {
    backend.setGhost(chunkOf(0));
    backend.setGhostVerdict({ tone: "fits", hit: null, blockers: [], precise: false });
  });
  const mates = ghostLooksAfter((backend) => {
    backend.setGhost(chunkOf(0));
    backend.setGhostVerdict({ tone: "mates", hit: null, blockers: [], precise: false });
  });
  const warns = ghostLooksAfter((backend) => {
    backend.setGhost(chunkOf(0));
    backend.setGhostVerdict({ tone: "warns", hit: null, precise: false, blockers: [] });
  });
  const refusedAfter = ghostLooksAfter((backend) => {
    backend.setGhost(chunkOf(0));
    backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [], precise: false });
  });
  const refusedBefore = ghostLooksAfter((backend) => {
    backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [], precise: false });
    backend.setGhost(chunkOf(0));
  });
  const cleared = ghostLooksAfter((backend) => {
    backend.setGhost(chunkOf(0));
    backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [], precise: false });
    backend.setGhostVerdict(null);
  });
  const ownColours = ["ffffff 000000"];
  const amberGlow = "b87a00";

  expect({ plain, fits, mates, warns, refusedAfter, refusedBefore, cleared }).toEqual({
    plain: { body: ownColours, hatched: false, footprint: null },
    fits: { body: ownColours, hatched: false, footprint: CUE_FITS_SRGB.toString(16) },
    mates: { body: ownColours, hatched: false, footprint: CUE_FITS_SRGB.toString(16) },
    warns: {
      body: [`ffffff ${amberGlow}`],
      hatched: false,
      footprint: CUE_WARNS_SRGB.toString(16),
    },
    refusedAfter: {
      body: [`ffffff ${CUE_REFUSED_SRGB.toString(16)}`],
      hatched: true,
      footprint: CUE_REFUSED_SRGB.toString(16),
    },
    refusedBefore: {
      body: [`ffffff ${CUE_REFUSED_SRGB.toString(16)}`],
      hatched: true,
      footprint: CUE_REFUSED_SRGB.toString(16),
    },
    cleared: { body: ownColours, hatched: false, footprint: null },
  });
});

it("boxes a refused ghost's hit cell only while the ghost is placed", () => {
  const backend = ghostBackend();
  backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [], precise: false });
  backend.setGhost(chunkOf(0));
  const beforePlaced = ghostHitShown(backend);
  backend.placeGhost(320, 0, -140, 0);
  const placed = ghostHitShown(backend);
  backend.setGhostVerdict({ tone: "fits", hit: null, blockers: [], precise: false });
  const fits = ghostHitShown(backend);
  backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [], precise: false });
  backend.setGhost(null);

  expect({ beforePlaced, placed, fits, cleared: ghostHitShown(backend) }).toEqual({
    beforePlaced: null,
    placed: { x: 330, y: 16, z: -130, size: [20, 16, 20] },
    fits: null,
    cleared: null,
  });
});

function blockersShown(backend: ThreeSceneBackend) {
  const shown: ReadonlyArray<{ readonly object: Object3D }> = backend["blockerObjects"];
  return shown.map(({ object }) => ({
    y: object.position.y,
    size: [object.scale.x, object.scale.y, object.scale.z],
    inScene: object.parent !== null,
  }));
}

it("outlines each blocker a refused verdict names, and drops the outlines when the verdict clears", () => {
  const backend = ghostBackend();
  const plate = { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 };
  const piece = { minX: -320, minY: 8, minZ: -40, maxX: 0, maxY: 32, maxZ: 40 };
  backend.setGhost(chunkOf(0));
  backend.setGhostVerdict({
    tone: "refused",
    hit: HIT_CELL,
    blockers: [plate, piece],
    precise: false,
  });
  const refused = blockersShown(backend);
  backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [piece], precise: false });
  const fewer = blockersShown(backend);
  backend.setGhostVerdict(null);

  expect({ refused, fewer, cleared: blockersShown(backend) }).toEqual({
    refused: [
      { y: 4, size: [640, 8, 640], inScene: true },
      { y: 20, size: [320, 24, 80], inScene: true },
    ],
    fewer: [{ y: 20, size: [320, 24, 80], inScene: true }],
    cleared: [],
  });
});

function ghostOutlineShown(backend: ThreeSceneBackend) {
  const outline: Object3D = backend["ghostOutline"];
  const ghost: Object3D | undefined = backend["ghost"];
  if (!outline.visible || outline.parent !== ghost) return null;
  return {
    centre: [outline.position.x, outline.position.y, outline.position.z],
    size: [outline.scale.x, outline.scale.y, outline.scale.z],
  };
}

it("outlines the ghost's bounds in precise mode only, whatever its tone, and keeps the outline on a rebuilt ghost", () => {
  const backend = ghostBackend();
  backend.setGhost(chunkOf(0));
  const magnetic = ghostOutlineShown(backend);
  backend.setGhostVerdict({ tone: "refused", hit: HIT_CELL, blockers: [], precise: true });
  const refused = ghostOutlineShown(backend);
  backend.setGhostVerdict({ tone: null, hit: null, blockers: [], precise: true });
  backend.setGhost(chunkOf(0));
  const rebuilt = ghostOutlineShown(backend);
  backend.setGhostVerdict({ tone: "fits", hit: null, blockers: [], precise: false });

  const outlined = { centre: [10, 10, 0], size: [20, 20, 0] };
  expect({ magnetic, refused, rebuilt, back: ghostOutlineShown(backend) }).toEqual({
    magnetic: null,
    refused: outlined,
    rebuilt: outlined,
    back: null,
  });
});

interface PlacedRecord {
  readonly group: Object3D;
  readonly meshCount: number;
  readonly tier: number;
}

interface Rebuild {
  readonly how: string;
  readonly prepare: (backend: ThreeSceneBackend) => void;
  readonly rebuild: (backend: ThreeSceneBackend) => void;
  readonly fresh: (backend: ThreeSceneBackend) => void;
}

interface ChunkChange {
  readonly voxelized: boolean;
  readonly moved: boolean;
  readonly turned: boolean;
  readonly joined: boolean;
}

const AS_PLACED: ChunkChange = { voxelized: false, moved: false, turned: false, joined: false };
const QUARTER_TURN = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0];
const TRANSLATION_X = 3;
const MOVED_PART_X = 100;
const MOVED_STUD_X = 60;
const JOINED_PART_X = 40;

function translatedX(transform: ReadonlyArray<number>, x: number): ReadonlyArray<number> {
  return transform.map((value, i) => (i === TRANSLATION_X ? x : value));
}

function studsAndPartsAt({ voxelized, moved, turned, joined }: ChunkChange): ChunkInstances {
  const parts = [IDENTITY, translatedX(TILTED, moved ? MOVED_PART_X : 0)];
  const flags = [0, voxelized ? 1 : 0];
  if (joined) {
    parts.push(translatedX(IDENTITY, JOINED_PART_X));
    flags.push(1);
  }
  return {
    originX: 0,
    originZ: 0,
    count: parts.length,
    partIndex: new Uint16Array(parts.length),
    colorIndex: Uint16Array.from(parts, (_, i) => i % 2),
    matrices: Float32Array.from(parts.flat()),
    voxelized: Uint8Array.from(flags),
    studs: {
      count: 3,
      primitiveIndex: Uint8Array.of(0, 0, 0),
      colorIndex: Uint16Array.of(0, 1, 0),
      matrices: Float32Array.from([
        ...translatedX(IDENTITY, moved ? MOVED_STUD_X : 0),
        ...TILTED,
        ...translatedX(turned ? QUARTER_TURN : IDENTITY, 20),
      ]),
    },
  };
}

function placedAs(change: ChunkChange): (backend: ThreeSceneBackend) => void {
  return (backend) => backend.setChunk(1, studsAndPartsAt(change));
}

function placedChange(how: string, change: Partial<ChunkChange>): Rebuild {
  const place = placedAs({ ...AS_PLACED, ...change });
  return { how, prepare: () => undefined, rebuild: place, fresh: place };
}

const REBUILDS: ReadonlyArray<Rebuild> = [
  {
    how: "its part meshes arrived",
    prepare: () => undefined,
    rebuild: (backend) =>
      backend.setPartMeshes([{ index: 0, level: "detailed", part: part("a", 40) }]),
    fresh: (backend) => {
      backend.setPartMeshes([{ index: 0, level: "detailed", part: part("a", 40) }]);
      placedAs(AS_PLACED)(backend);
    },
  },
  placedChange("a far model changed one placeable's flags", { voxelized: true }),
  placedChange("a later part and the first stud moved", { moved: true }),
  placedChange("a far-drawn part joined the group's last run", { joined: true }),
  placedChange("a stud turned in place", { turned: true }),
  {
    how: "the tier changed after a deferred rebuild",
    prepare: (backend) => {
      backend.forceTier("near");
      backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
    },
    rebuild: (backend) => backend.forceTier("mid"),
    fresh: (backend) => {
      backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
      placedAs(AS_PLACED)(backend);
    },
  },
];

function placedRecord(backend: ThreeSceneBackend, key = 1): PlacedRecord {
  const chunks: Map<number, PlacedRecord> = backend["chunks"];
  const record = chunks.get(key);
  if (!record) throw new Error(`chunk ${key} is not placed`);
  return record;
}

function untieredBackend(alpha = OPAQUE): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [part("a", 20)], studPrimitives: [stud()] },
    colors: plasticColors(TWO_COLOURS_SRGB, Uint8Array.of(OPAQUE, alpha)),
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  });
  return backend;
}

function instancedDescendants(backend: ThreeSceneBackend): ReadonlyArray<InstancedMesh | StudMesh> {
  const found: Array<InstancedMesh | StudMesh> = [];
  placedRecord(backend).group.traverse((object) => {
    if (object instanceof InstancedMesh || object instanceof StudMesh) found.push(object);
  });
  return found;
}

const SPHERE_SLACK_LDU = 1e-6;

function drawnInstanceMatrix(
  backend: ThreeSceneBackend,
  mesh: InstancedMesh | StudMesh,
  i: number,
): Matrix4 {
  if (mesh instanceof StudMesh) return studMatrixOf(backend, mesh, i);
  const matrix = new Matrix4();
  mesh.getMatrixAt(i, matrix);
  return matrix;
}

function spheresHoldEveryInstance(backend: ThreeSceneBackend): boolean {
  return instancedDescendants(backend).every((mesh) => {
    if (!mesh.visible) return true;
    const sphere = mesh.boundingSphere;
    const local = mesh.geometry.boundingSphere;
    if (!sphere || !local) return false;
    const count = mesh instanceof StudMesh ? mesh.geometry.instanceCount : mesh.count;
    return Array.from({ length: count }, (_, i) =>
      local.clone().applyMatrix4(drawnInstanceMatrix(backend, mesh, i)),
    ).every(
      (instance) =>
        instance.center.distanceTo(sphere.center) + instance.radius <=
        sphere.radius + SPHERE_SLACK_LDU,
    );
  });
}

function instancesText(
  attribute: BufferAttribute | InterleavedBufferAttribute | null,
  count: number,
): string {
  if (!attribute) return "none";
  return Array.from({ length: count * attribute.itemSize }, (_, k) =>
    attribute.getComponent(Math.floor(k / attribute.itemSize), k % attribute.itemSize),
  ).join(",");
}

function verticesText(geometry: BufferGeometry): string {
  const position = geometry.getAttribute("position");
  return Array.from({ length: position.count }, (_, i) =>
    [position.getX(i), position.getY(i), position.getZ(i)].join(" "),
  ).join(",");
}

function chunkRowText(row: Object3D): string {
  const shown = row.visible ? "shown" : "hidden";
  const looks = `edge ${edgeIdOf(row)}, shadows ${String(row instanceof Mesh && row.castShadow)}/${String(row instanceof Mesh && row.receiveShadow)}`;
  if (row instanceof StudMesh) {
    const count = row.geometry.instanceCount;
    return `${shown} ${count} studs of ${verticesText(row.geometry)} at ${instancesText(row.geometry.getAttribute("studTranslations"), count)} bases ${instancesText(row.geometry.getAttribute("studBasisAndColorIndex"), count)}, ${materialText(row.material)}, ${sphereText(row.boundingSphere)}, ${looks}`;
  }
  if (row instanceof ColorIndexedMesh) {
    return `${shown} ${row.count} parts of ${verticesText(row.geometry)} at ${instancesText(row.instanceMatrix, row.count)} coloured ${instancesText(row.instanceColor, row.count)} indices ${instancesText(row.instanceColorIndex, row.count)}, ${materialText(row.material)}, ${sphereText(row.boundingSphere)}, ${looks}`;
  }
  return `${shown} ${row.type}`;
}

function drawnChunkRows(backend: ThreeSceneBackend): ReadonlyArray<ReadonlyArray<string>> {
  return (["near", "mid", "far"] as const).map((tier) => {
    backend.forceTier(tier);
    return placedRecord(backend).group.children.map(chunkRowText);
  });
}

const COARSE_STUD_SIZE = 8;

function coarseStudBackend(): ThreeSceneBackend {
  const backend = edgeBackend();
  backend.setFarStuds([stud(COARSE_STUD_SIZE)]);
  return backend;
}

const TIERINGS = [
  { tiering: "tiered", backendOf: coarseStudBackend },
  { tiering: "untiered", backendOf: untieredBackend },
] as const;

describe.each(REBUILDS)("a chunk rebuilt because $how", ({ prepare, rebuild, fresh }) => {
  it.each(TIERINGS)(
    "draws, row for row in every tier, what a backend that never held the chunk before draws for it, $tiering",
    ({ backendOf }) => {
      const rebuilt = backendOf();
      rebuilt.forceTier("mid");
      rebuilt.setChunk(1, studsAndPartsAt(AS_PLACED));
      prepare(rebuilt);
      rebuild(rebuilt);
      const built = backendOf();
      built.forceTier("mid");
      fresh(built);

      expect(drawnChunkRows(rebuilt)).toEqual(drawnChunkRows(built));
    },
  );

  it("gives every instanced mesh and drawn state of the rebuilt chunk a bounding sphere that holds every instance it draws, tiered or not", () => {
    const tiered = edgeBackend();
    tiered.forceTier("mid");
    tiered.setChunk(1, studsAndPartsAt(AS_PLACED));
    prepare(tiered);
    rebuild(tiered);
    const untiered = untieredBackend();
    untiered.setChunk(1, studsAndPartsAt(AS_PLACED));
    prepare(untiered);
    rebuild(untiered);

    const asRebuilt = spheresHoldEveryInstance(tiered);
    const matches = (["near", "mid", "far"] as const).map((tier) => {
      tiered.forceTier(tier);
      return spheresHoldEveryInstance(tiered);
    });

    expect({
      asRebuilt,
      tiered: matches,
      untiered: spheresHoldEveryInstance(untiered),
    }).toEqual({
      asRebuilt: true,
      tiered: [true, true, true],
      untiered: true,
    });
  });
});

it.each([
  { drawing: true, settles: "after the frame that draws each rebuild" },
  { drawing: false, settles: "after each rebuild when nothing draws" },
])(
  `keeps the meshes a chunk rebuild drops while the next ${String(KEPT_GENERATIONS)} rebuilds settle without them, so a rebuild that wants them back draws them again, and disposes them when one more settles without them, settling $settles`,
  ({ drawing }) => {
    const backend = new ThreeSceneBackend();
    backend.setPalette(palette([part("a", 20), part("b", 20)]));
    const rebuild = (chunk: ChunkInstances): void => {
      backend.setChunk(1, chunk);
      if (drawing) drawnScene(backend);
    };
    rebuild(chunkOf(0));
    const first = renderablesUnder(placedRecord(backend).group);
    const watch = new DisposeWatch();
    watch.watch(first);
    const droppedThenKept = (): void => {
      for (let settle = 0; settle <= KEPT_GENERATIONS; settle++) rebuild(chunkOf(1));
    };
    droppedThenKept();
    const disposedWhileKept = watch.disposedAmong(first);
    rebuild(chunkOf(0));
    const drawnAgain = renderablesUnder(placedRecord(backend).group);
    droppedThenKept();
    const disposedWhileKeptAgain = watch.disposedAmong(first);
    rebuild(chunkOf(1));

    expect({
      disposedWhileKept,
      drawsTheKeptMeshesAgain: drawnAgain.length > 0 && drawnAgain.every((r) => first.includes(r)),
      disposedWhileKeptAgain,
      disposedAfterOneMore: watch.disposedAmong(first),
    }).toEqual({
      disposedWhileKept: [],
      drawsTheKeptMeshesAgain: true,
      disposedWhileKeptAgain: [],
      disposedAfterOneMore: ["Mesh object"],
    });
  },
);

it("releases the previous world's unused meshes after drawing the next world, keeping the meshes the next world reuses and what they share", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette([part("a", 20), part("b", 20), part("c", 20)]));
  backend.setChunk(1, chunkWith([{ part: 0 }, { part: 1 }, { part: 2 }]));
  drawnScene(backend);
  const previous = renderablesUnder(placedRecord(backend).group);
  const watch = new DisposeWatch();
  watch.watch(previous);
  const reused = previous[0];

  backend.deleteChunk(1);
  backend.setChunk(2, chunkOf(0));
  backend.releaseRetiredRows();
  drawnScene(backend);
  const current = renderablesUnder(placedRecord(backend, 2).group);

  expect(previous).toHaveLength(3);
  expect(current).toEqual([reused]);
  expect(watch.disposedAmong(previous)).toEqual(["Mesh object", "Mesh object"]);
});

const SHADOWS_ONLY = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: true,
  oit: false,
} as const;
const HARDWARE = false;
const SOFTWARE = true;
const TALL_COLUMN_LDU = 1_200;

function standing(id: string, width: number, height: number): PartAsset {
  return {
    ...part(id, width),
    boundsMax: [width, height, 0],
    mesh: { ...triangle(width), positions: Float32Array.of(0, 0, 0, width, 0, 0, 0, height, 0) },
  };
}

const SHADOWED_PARTS = [...PARTS, standing("tall", 20, TALL_COLUMN_LDU)];
const TALL_COLUMN_PART = PARTS.length;
const SHADOWED_PART_SIZES = SHADOWED_PARTS.map(({ boundsMax }) => ({
  width: boundsMax[0] ?? 0,
  height: boundsMax[1] ?? 0,
}));

interface ShadowedBackend {
  readonly backend: ThreeSceneBackend;
  readonly sun: DirectionalLight;
}

function shadowedBackend(
  chunkOrigins: ReadonlyArray<readonly [number, number]>,
  look: LookSettings = SHADOWS_ONLY,
  software = HARDWARE,
): ShadowedBackend {
  const { backend } = tieredBackend();
  backend.setPalette(palette(SHADOWED_PARTS));
  backend.resize(640, 480);
  const renderer = stubRenderer();
  backend["renderer"] = renderer;
  backend["light"](renderer, look, software);
  setChunks(backend, chunkOrigins);
  const sun: DirectionalLight = backend["sun"];
  return { backend, sun };
}

function setChunks(
  backend: ThreeSceneBackend,
  chunkOrigins: ReadonlyArray<readonly [number, number]>,
): void {
  chunkOrigins.forEach(([originX, originZ], key) =>
    backend.setChunk(key, { ...chunkOf(0), originX, originZ }),
  );
}

function shadowMapRedrawn({ backend, sun }: ShadowedBackend): boolean {
  backend.renderFrame(frameStats());
  const redrawn = sun.shadow.needsUpdate;
  sun.shadow.needsUpdate = false;
  return redrawn;
}

const TOWN_CHUNKS = [
  [0, 0],
  [CHUNK_LDU, 0],
  [4 * CHUNK_LDU, 2 * CHUNK_LDU],
] as const;
const TOWN_VIEW = [1_600, 6_000, 9_000, 1_600, 0, 640] as const;

function stopClock(): void {
  vi.useFakeTimers({ toFake: ["performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

it("redraws the shadow map only when what casts, a tier, the render origin or the fitted area changes, and never for a view move inside its fit", () => {
  stopClock();
  const shadowed = shadowedBackend(TOWN_CHUNKS);
  const { backend } = shadowed;
  showView(backend, ...TOWN_VIEW);
  const opened = shadowMapRedrawn(shadowed);
  showView(backend, 1_500, 6_000, 8_900, 1_550, 0, 600);
  const orbited = shadowMapRedrawn(shadowed);
  const still = shadowMapRedrawn(shadowed);
  backend.setChunk(9, { ...chunkOf(0), originX: 2 * CHUNK_LDU, originZ: CHUNK_LDU });
  const placed = shadowMapRedrawn(shadowed);
  backend.setVehicle(0, chunkOf(0));
  backend.setVehiclePose(0, 640, 0, 320, 0);
  const vehicle = shadowMapRedrawn(shadowed);
  backend.setVehiclePose(0, 640, 0, 320, 0);
  const vehicleStill = shadowMapRedrawn(shadowed);
  showView(backend, 1_600, 60_000, 90_000, 1_600 + 9 * CHUNK_LDU, 0, 640);
  const zoomedOut = shadowMapRedrawn(shadowed);
  const zoomedOutAtRest = shadowMapRedrawn(shadowed);
  backend.setShadows(false);
  backend.setVehiclePose(0, 660, 0, 320, 0);
  const turnedOff = shadowMapRedrawn(shadowed);
  backend.setShadows(true);
  const turnedOn = shadowMapRedrawn(shadowed);
  backend.setShadows(false);
  const turnedOffAgain = shadowMapRedrawn(shadowed);
  backend.setShadows(true);
  const turnedOnUnchanged = shadowMapRedrawn(shadowed);

  expect({
    opened,
    orbited,
    still,
    placed,
    vehicle,
    vehicleStill,
    zoomedOut,
    zoomedOutAtRest,
    turnedOff,
    turnedOn,
    turnedOffAgain,
    turnedOnUnchanged,
  }).toEqual({
    opened: true,
    orbited: false,
    still: false,
    placed: true,
    vehicle: true,
    vehicleStill: false,
    zoomedOut: false,
    zoomedOutAtRest: true,
    turnedOff: false,
    turnedOn: true,
    turnedOffAgain: false,
    turnedOnUnchanged: false,
  });
});

interface ShadowDraw {
  readonly stillAgain: boolean;
  readonly movingVehicles: ReadonlyArray<number>;
}

it("draws again only the shadows of vehicles that move, and the still casters again only when one of them changes, starts moving or has stopped by the next such change", () => {
  const shadowed = shadowedBackend(TOWN_CHUNKS);
  const { backend } = shadowed;
  const vehicles: Map<number, { group: VehicleGroup }> = backend["vehicles"];
  const drawNext = vi.spyOn<StillShadowNode, "drawNext">(backend["sunShadow"], "drawNext");
  const drawn = (): ShadowDraw | null => {
    drawNext.mockClear();
    if (!shadowMapRedrawn(shadowed)) return null;
    const [stillAgain = false, vehiclesMove = false] = drawNext.mock.lastCall ?? [];
    const movingVehicles = [...vehicles].flatMap(([id, { group }]) => (group.moves ? [id] : []));
    if (vehiclesMove !== movingVehicles.length > 0) throw new Error("moving vehicles miscounted");
    return { stillAgain, movingVehicles };
  };
  const place = (vehicle: number, x: number) => backend.setVehiclePose(vehicle, x, 0, 320, 0);
  const addVehicle = (vehicle: number, x: number) => {
    backend.setVehicle(vehicle, chunkOf(0));
    place(vehicle, x);
  };
  showView(backend, ...TOWN_VIEW);
  addVehicle(0, 100);
  addVehicle(1, 900);
  drawn();
  backend.setChunk(9, { ...chunkOf(0), originX: 2 * CHUNK_LDU, originZ: CHUNK_LDU });
  const placed = drawn();
  place(0, 110);
  const sets = drawn();
  place(0, 120);
  const runs = drawn();
  const waits = drawn();
  place(0, 130);
  place(1, 910);
  const bothRun = drawn();
  place(0, 140);
  const secondStops = drawn();
  backend.deleteVehicle(1);
  const secondLeaves = drawn();
  place(0, 150);
  backend.setChunk(9, { ...chunkOf(0), originX: 3 * CHUNK_LDU, originZ: CHUNK_LDU });
  const placedMeanwhile = drawn();
  backend.deleteChunk(9);
  const placedAtRest = drawn();

  expect({
    placed,
    sets,
    runs,
    waits,
    bothRun,
    secondStops,
    secondLeaves,
    placedMeanwhile,
    placedAtRest,
  }).toEqual({
    placed: { stillAgain: true, movingVehicles: [] },
    sets: { stillAgain: true, movingVehicles: [0] },
    runs: { stillAgain: false, movingVehicles: [0] },
    waits: null,
    bothRun: { stillAgain: true, movingVehicles: [0, 1] },
    secondStops: { stillAgain: false, movingVehicles: [0, 1] },
    secondLeaves: { stillAgain: false, movingVehicles: [0] },
    placedMeanwhile: { stillAgain: true, movingVehicles: [0] },
    placedAtRest: { stillAgain: true, movingVehicles: [] },
  });
});

function tiersOf(backend: ThreeSceneBackend): string {
  const stats = frameStats();
  backend["readTierStats"](stats);
  return `${stats.nearChunks} near, ${stats.midChunks} mid, ${stats.farChunks} far`;
}

const LEAST_VISIBLE_TEXELS = 1e-3;
const SHADOW_CASTERS_AT = [
  [0, 0, 0],
  [CHUNK_LDU, 24, 0],
  [4 * CHUNK_LDU, 100, 2 * CHUNK_LDU],
] as const;

function shadowMapPositions({ backend, sun }: ShadowedBackend): ReadonlyArray<number> {
  const renderOriginX: number = backend["renderOriginX"];
  const renderOriginZ: number = backend["renderOriginZ"];
  return SHADOW_CASTERS_AT.flatMap(([x, y, z]) => [
    ...new Vector3(x - renderOriginX, y, z - renderOriginZ).applyMatrix4(sun.shadow.matrix),
  ]);
}

const MS_UNTIL_THE_ORIGIN_FOLLOWS = 250;

it("keeps the shadow map in place while a pan carries the render origin along, and redraws it once, when the origin has settled under the resting view", () => {
  stopClock();
  const shadowed = shadowedBackend(TOWN_CHUNKS);
  const { backend, sun } = shadowed;
  backend.setVehicle(0, chunkOf(0));
  showView(backend, ...TOWN_VIEW);
  drawUntilRest(backend);
  sun.shadow.updateMatrices(sun);
  sun.shadow.needsUpdate = false;
  const drawnAt = shadowMapPositions(shadowed);
  const [eyeX, eyeY, eyeZ, atX, atY, atZ] = TOWN_VIEW;
  const panFrame = (alongX: number) => {
    showView(backend, eyeX + alongX, eyeY, eyeZ, atX + alongX, atY, atZ);
    const redrawn = shadowMapRedrawn(shadowed);
    const driftTexels = shadowMapPositions(shadowed).map(
      (position, axis) => Math.abs(position - (drawnAt[axis] ?? 0)) * sun.shadow.mapSize.x,
    );
    return { redrawn, drifted: Math.max(...driftTexels) > LEAST_VISIBLE_TEXELS };
  };
  const rebasesBefore = backend.rebaseLog().length;
  const panned = [1, 4, 9, 10].map((chunks) => panFrame(chunks * CHUNK_LDU));

  expect(backend.rebaseLog().length).toBe(rebasesBefore + 1);
  expect(panned).toEqual(panned.map(() => ({ redrawn: false, drifted: false })));
  expect({ redrawn: shadowMapRedrawn(shadowed), owed: backend.needsFrame() }).toEqual({
    redrawn: false,
    owed: false,
  });
  vi.advanceTimersByTime(MS_UNTIL_THE_ORIGIN_FOLLOWS);
  expect(backend.needsFrame()).toBe(true);
  expect(shadowMapRedrawn(shadowed)).toBe(true);
  expect(shadowMapRedrawn(shadowed)).toBe(false);
});

const LOW_VIEW = [1_600, 800, 3_000, 1_600, 0, 640] as const;

it("keeps the shadow map when the view comes back from the 2D plan to where it was, whatever tiers and render origins it passed on the way", () => {
  stopClock();
  const shadowed = shadowedBackend(TOWN_CHUNKS);
  const { backend, sun } = shadowed;
  backend.setFarStuds([]);
  const [eyeX, eyeY, eyeZ, atX, atY, atZ] = LOW_VIEW;
  backend.setVehicle(0, chunkOf(0));
  backend.setVehiclePose(0, eyeX, 0, eyeZ, 0);
  const redrawnOver = (frames: number) =>
    Array.from({ length: frames }, () => {
      vi.advanceTimersByTime(MS_UNTIL_THE_ORIGIN_FOLLOWS);
      return shadowMapRedrawn(shadowed);
    }).includes(true);
  const above = (height: number, planHalfHeight?: number) => {
    showView(backend, atX, height, atZ + 1, atX, atY, atZ, planHalfHeight);
    return shadowMapRedrawn(shadowed);
  };
  showView(backend, eyeX, eyeY, eyeZ, atX, atY, atZ);
  drawUntilRest(backend);
  redrawnOver(MOST_FRAMES_TO_REST);
  sun.shadow.needsUpdate = false;
  const tiersAtRest = tiersOf(backend);

  const leaving = above(FAR_TIER_EYE_HEIGHT_LDU);
  const tiersPassed = tiersOf(backend);
  above(FAR_TIER_EYE_HEIGHT_LDU, CHUNK_LDU);
  const inThePlan = redrawnOver(MOST_FRAMES_TO_REST);
  const returning = above(FAR_TIER_EYE_HEIGHT_LDU);
  showView(backend, eyeX, eyeY, eyeZ, atX, atY, atZ);
  const back = redrawnOver(MOST_FRAMES_TO_REST);

  expect({
    sameTiers: tiersPassed === tiersAtRest,
    leaving,
    inThePlan,
    returning,
    back,
    owed: backend.needsFrame(),
  }).toEqual({
    sameTiers: false,
    leaving: false,
    inThePlan: false,
    returning: false,
    back: false,
    owed: false,
  });
});

const NEAR_EYE_HEIGHT_LDU = 800;
const MID_EYE_HEIGHT_LDU = 3_000;
const FAR_TIER_EYE_HEIGHT_LDU = 12_000;
const OVER_AT_THE_MID_TIER_LDU = 6 * CHUNK_LDU;
const ITEM = 5;

it.each([
  { chunk: "a chunk of parts", farModel: false },
  { chunk: "a chunk drawn by a far model", farModel: true },
])(
  "draws the new tier of $chunk into the shadow map when the view rests, or at once when a far model gives way to its parts",
  ({ farModel }) => {
    stopClock();
    const shadowed = shadowedBackend([[0, 0]]);
    const { backend } = shadowed;
    backend.setFarStuds([]);
    if (farModel) backend.setFarModel(7, { ...FAR_MODEL, chunkKeys: [0] });
    const frameFrom = (eyeHeight: number) => {
      showView(backend, 320, eyeHeight, 321, 320, 0, 320);
      return restingFrame();
    };
    const restingFrame = () => {
      const redrawn = shadowMapRedrawn(shadowed);
      return { redrawn, asksForAnother: backend.needsFrame() };
    };
    frameFrom(NEAR_EYE_HEIGHT_LDU);
    restingFrame();

    expect({
      toMid: frameFrom(MID_EYE_HEIGHT_LDU),
      backToNear: frameFrom(NEAR_EYE_HEIGHT_LDU),
      toFar: frameFrom(FAR_TIER_EYE_HEIGHT_LDU),
      rested: restingFrame(),
      restedAgain: restingFrame(),
      leavingFar: frameFrom(MID_EYE_HEIGHT_LDU),
      restedAtMid: restingFrame(),
    }).toEqual({
      toMid: { redrawn: false, asksForAnother: true },
      backToNear: { redrawn: false, asksForAnother: true },
      toFar: { redrawn: false, asksForAnother: true },
      rested: { redrawn: true, asksForAnother: false },
      restedAgain: { redrawn: false, asksForAnother: false },
      leavingFar: { redrawn: farModel, asksForAnother: true },
      restedAtMid: { redrawn: !farModel, asksForAnother: false },
    });
  },
);

it("waits for the view to rest before it draws a parked car's new level into the shadow map, but draws a running car's with the moving shadows at once", () => {
  stopClock();
  const shadowed = shadowedBackend([]);
  const { backend } = shadowed;
  backend.setFarStuds([]);
  const vehicles: Map<number, { body: { tier: number } }> = backend["vehicles"];
  const drawNext = vi.spyOn<StillShadowNode, "drawNext">(backend["sunShadow"], "drawNext");
  const frame = () => {
    drawNext.mockClear();
    const redrawn = shadowMapRedrawn(shadowed);
    const [stillAgain = false] = drawNext.mock.lastCall ?? [];
    return redrawn ? { stillAgain } : null;
  };
  const frameFrom = (eyeHeight: number) => {
    const before = vehicles.get(0)?.body.tier;
    showView(backend, 320, eyeHeight, 321, 320, 0, 320);
    const changedLevel = vehicles.get(0)?.body.tier !== before;
    return { changedLevel, drawn: frame() };
  };
  backend.setVehicle(0, chunkOf(0));
  backend.setVehiclePose(0, 320, 0, 320, 0);
  frameFrom(NEAR_EYE_HEIGHT_LDU);
  backend.setChunk(1, chunkOf(0));
  frame();
  backend.deleteChunk(1);
  frame();

  const parked = [frameFrom(MID_EYE_HEIGHT_LDU), frame()];
  backend.setVehiclePose(0, 321, 0, 320, 0);
  frame();
  const running = [frameFrom(NEAR_EYE_HEIGHT_LDU), frame()];

  expect(parked).toEqual([{ changedLevel: true, drawn: null }, { stillAgain: true }]);
  expect(running).toEqual([{ changedLevel: true, drawn: { stillAgain: false } }, null]);
});

it("keeps the still casters' shadows when the view comes back to where it was, though a train drove off to another tier meanwhile", () => {
  stopClock();
  const shadowed = shadowedBackend([[0, 0]]);
  const { backend } = shadowed;
  backend.setFarStuds([]);
  backend.setVehicle(0, chunkOf(0));
  const redrawnFrom = (eyeHeight: number) => {
    showView(backend, 320, eyeHeight, 321, 320, 0, 320);
    return shadowMapRedrawn(shadowed);
  };
  const drives = (x: number) => {
    backend.setVehiclePose(0, x, 0, 320, 0);
    return shadowMapRedrawn(shadowed);
  };
  redrawnFrom(NEAR_EYE_HEIGHT_LDU);
  drawUntilRest(backend);
  drives(10);
  drives(20);
  const trainLeaves = drives(OVER_AT_THE_MID_TIER_LDU);

  expect({
    trainLeaves,
    away: redrawnFrom(MID_EYE_HEIGHT_LDU),
    back: redrawnFrom(NEAR_EYE_HEIGHT_LDU),
    rested: shadowMapRedrawn(shadowed),
  }).toEqual({ trainLeaves: true, away: false, back: false, rested: false });
});

it("shows an item's parts in every chunk it spans on coming back from the 2D plan, when the mesh it waited for in one of them arrived meanwhile", () => {
  const { backend } = shadowedBackend([]);
  backend.setFarStuds([]);
  backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  backend.expectMesh(0);
  const look = (planHalfHeight?: number) => {
    showView(backend, 320, NEAR_EYE_HEIGHT_LDU, 321, 320, 0, 320, planHalfHeight);
    backend.renderFrame(frameStats());
  };
  look();
  [0, OVER_AT_THE_MID_TIER_LDU].forEach((originX, key) =>
    backend.setChunk(key, { ...chunkOf(0), originX, owners: Uint32Array.of(ITEM) }),
  );
  look();
  const shown = () => partMeshes(backend).map((mesh) => mesh.instanceMatrix.array[0] !== 0);
  const tiers = tiersOf(backend);
  const waiting = shown();
  look(CHUNK_LDU);
  backend.setPartMeshes([{ index: 0, level: "detailed", part: part("a", 40) }]);
  look();

  expect({ tiers, waiting, back: shown() }).toEqual({
    tiers: "1 near, 1 mid, 0 far",
    waiting: [false],
    back: [true],
  });
});

it("leaves a chunk as it was on coming back from the 2D plan when only a mesh its tier doesn't draw has arrived, and rebuilds it once its tier does", () => {
  stopClock();
  const shadowed = shadowedBackend([[0, 0]]);
  const { backend } = shadowed;
  backend.setFarStuds([]);
  const redrawnFrom = (eyeHeight: number, planHalfHeight?: number) => {
    showView(backend, 320, eyeHeight, 321, 320, 0, 320, planHalfHeight);
    return shadowMapRedrawn(shadowed);
  };
  redrawnFrom(NEAR_EYE_HEIGHT_LDU);
  drawUntilRest(backend);
  backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  redrawnFrom(NEAR_EYE_HEIGHT_LDU, CHUNK_LDU);

  const record = backend["chunks"].get(0);
  const back = redrawnFrom(NEAR_EYE_HEIGHT_LDU);
  const waitingOnReturn = record?.needsRebuild;
  const toMid = redrawnFrom(MID_EYE_HEIGHT_LDU);
  expect({
    back,
    waitingOnReturn,
    toMid,
    waitingAtMid: record?.needsRebuild,
    rested: shadowMapRedrawn(shadowed),
    restedAgain: shadowMapRedrawn(shadowed),
  }).toEqual({
    back: false,
    waitingOnReturn: true,
    toMid: false,
    waitingAtMid: false,
    rested: true,
    restedAgain: false,
  });
});

it("redraws the shadow map at rest when a chunk rebuilds with a new mesh and returns to the tier the map was drawn with", () => {
  stopClock();
  const shadowed = shadowedBackend([[0, 0]]);
  const { backend } = shadowed;
  backend.setFarStuds([]);
  const redrawnFrom = (eyeHeight: number) => {
    showView(backend, 320, eyeHeight, 321, 320, 0, 320);
    return shadowMapRedrawn(shadowed);
  };
  redrawnFrom(FAR_TIER_EYE_HEIGHT_LDU);
  drawUntilRest(backend);
  const near = redrawnFrom(NEAR_EYE_HEIGHT_LDU);
  backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]);
  const mid = redrawnFrom(MID_EYE_HEIGHT_LDU);
  const far = redrawnFrom(FAR_TIER_EYE_HEIGHT_LDU);
  expect({ near, mid, far, rested: shadowMapRedrawn(shadowed) }).toEqual({
    near: false,
    mid: false,
    far: false,
    rested: true,
  });
});

it("holds back a shadow map nothing in view has needed yet while the 2D plan is shown, and draws it once the 3D view is back", () => {
  stopClock();
  const shadowed = shadowedBackend(TOWN_CHUNKS);
  const { backend, sun } = shadowed;
  const [eyeX, eyeY, eyeZ, atX, atY, atZ] = TOWN_VIEW;
  showView(backend, ...TOWN_VIEW);
  backend.renderFrame(frameStats());
  const neededAt3d = sun.shadow.needsUpdate;
  showView(backend, eyeX, eyeY, eyeZ, atX, atY, atZ, CHUNK_LDU);
  const drawnInPlan = shadowMapRedrawn(shadowed);
  showView(backend, ...TOWN_VIEW);

  expect({ neededAt3d, drawnInPlan, back: shadowMapRedrawn(shadowed) }).toEqual({
    neededAt3d: true,
    drawnInPlan: false,
    back: true,
  });
});

interface PlacedPart {
  readonly originX: number;
  readonly originZ: number;
  readonly partIndex: number;
}

type ViewPose = readonly [number, number, number, number, number, number];

interface ShadowedScene {
  readonly scene: string;
  readonly opened: ReadonlyArray<PlacedPart>;
  readonly view: ViewPose;
  readonly placedAfter: ReadonlyArray<PlacedPart>;
}

const TOWN_PARTS: ReadonlyArray<PlacedPart> = TOWN_CHUNKS.map(([originX, originZ]) => ({
  originX,
  originZ,
  partIndex: 0,
}));
const TALL_COLUMN = { originX: 4 * CHUNK_LDU, originZ: 0, partIndex: TALL_COLUMN_PART };
const ZOOM_LIMIT_CORNER_VIEW = [-636_000, 150_000, -636_500, -495_000, 0, -495_000] as const;
const MOST_FRAMES_TO_REST = 8;

function drawUntilRest(backend: ThreeSceneBackend): void {
  const stats = frameStats();
  let frames = 0;
  do {
    backend.renderFrame(stats);
    frames++;
  } while (backend.needsFrame() && frames < MOST_FRAMES_TO_REST);
}

function placeParts(
  backend: ThreeSceneBackend,
  placed: ReadonlyArray<PlacedPart>,
  firstKey: number,
): void {
  placed.forEach(({ originX, originZ, partIndex }, index) =>
    backend.setChunk(firstKey + index, { ...chunkOf(partIndex), originX, originZ }),
  );
}

function partsOutsideShadowCamera(
  { backend, sun }: ShadowedBackend,
  placed: ReadonlyArray<PlacedPart>,
): ReadonlyArray<string> {
  sun.shadow.updateMatrices(sun);
  const camera = sun.shadow.camera;
  const renderOriginX: number = backend["renderOriginX"];
  const renderOriginZ: number = backend["renderOriginZ"];
  const corner = new Vector3();
  const outside: string[] = [];
  for (const { originX, originZ, partIndex } of placed) {
    const { width, height } = SHADOWED_PART_SIZES[partIndex] ?? { width: 0, height: 0 };
    for (const y of [0, height]) {
      for (const x of [originX, originX + width]) {
        corner.set(x - renderOriginX, y, originZ - renderOriginZ).project(camera);
        if (Math.max(Math.abs(corner.x), Math.abs(corner.y), Math.abs(corner.z)) > 1) {
          outside.push(`${x}, ${y}, ${originZ}`);
        }
      }
    }
  }
  return outside;
}

const STREET_VIEW = [1_500, 900, 1_400, 1_550, 0, 600] as const;

function shadowArea({ sun }: ShadowedBackend): ReadonlyArray<number> {
  const { left, right, bottom, top, near, far } = sun.shadow.camera;
  return [left, right, bottom, top, near, far, ...sun.position, ...sun.target.position];
}

it("draws the shadow map once when shadows come back on after the view moved, over the same area as if they had stayed on", () => {
  stopClock();
  const [keptOn, turnedBackOn] = [shadowedBackend(TOWN_CHUNKS), shadowedBackend(TOWN_CHUNKS)];
  for (const { backend } of [keptOn, turnedBackOn]) {
    showView(backend, ...TOWN_VIEW);
    drawUntilRest(backend);
  }
  const openedArea = shadowArea(keptOn);
  turnedBackOn.backend.setShadows(false);
  for (const { backend } of [keptOn, turnedBackOn]) {
    showView(backend, ...STREET_VIEW);
    drawUntilRest(backend);
    vi.advanceTimersByTime(WELL_PAST_SETTLE_MS);
    drawUntilRest(backend);
  }
  turnedBackOn.sun.shadow.needsUpdate = false;
  turnedBackOn.backend.setShadows(true);

  expect(shadowMapRedrawn(turnedBackOn)).toBe(true);
  expect(turnedBackOn.backend.needsFrame()).toBe(false);
  expect(shadowArea(turnedBackOn)).toEqual(shadowArea(keptOn));
  expect(shadowArea(turnedBackOn)).not.toEqual(openedArea);
});

it.each<ShadowedScene>([
  { scene: "every chunk in view", opened: TOWN_PARTS, view: TOWN_VIEW, placedAfter: [] },
  {
    scene: "a model placed inside the kept fit that stands taller than the rest of the scene",
    opened: TOWN_PARTS,
    view: TOWN_VIEW,
    placedAfter: [TALL_COLUMN],
  },
  {
    scene: "a single part in the corner of the view's reach, seen from the zoom limit",
    opened: [{ originX: 0, originZ: 0, partIndex: 0 }],
    view: ZOOM_LIMIT_CORNER_VIEW,
    placedAfter: [],
  },
])(
  "fits the sun's shadow camera around $scene, from the ground to the tallest part",
  ({ opened, view, placedAfter }) => {
    const shadowed = shadowedBackend([]);
    placeParts(shadowed.backend, opened, 0);
    showView(shadowed.backend, ...view);
    drawUntilRest(shadowed.backend);
    placeParts(shadowed.backend, placedAfter, opened.length);
    drawUntilRest(shadowed.backend);

    expect(partsOutsideShadowCamera(shadowed, [...opened, ...placedAfter])).toEqual([]);
  },
);

it.each([
  { start: "shadows on a hardware renderer", look: SHADOWS_ONLY, software: HARDWARE, on: true },
  { start: "no shadows on a software renderer", look: SHADOWS_ONLY, software: SOFTWARE, on: false },
  {
    start: "no shadows when the look leaves them out",
    look: { ...SHADOWS_ONLY, shadows: false },
    software: HARDWARE,
    on: false,
  },
])("starts with $start, then hides and shows them as told", ({ look, software, on }) => {
  const { backend, sun } = shadowedBackend(TOWN_CHUNKS, look, software);
  const shown = () => sun.castShadow && sun.shadow.intensity > 0;
  const shownAfter = (told: boolean) => {
    backend.setShadows(told);
    return shown();
  };

  expect([shown(), shownAfter(false), shownAfter(true), shownAfter(false)]).toEqual([
    on,
    false,
    true,
    false,
  ]);
});

it.each([
  { scene: "without shadows", look: { ...SHADOWS_ONLY, shadows: false }, chunks: TOWN_CHUNKS },
  { scene: "with shadows", look: SHADOWS_ONLY, chunks: TOWN_CHUNKS },
  { scene: "with shadows and no chunks", look: SHADOWS_ONLY, chunks: [] },
])("asks for no further frame once a frame is drawn $scene", ({ look, chunks }) => {
  const { backend } = shadowedBackend(chunks, look);
  showView(backend, ...TOWN_VIEW);
  backend.renderFrame(frameStats());

  expect(backend.needsFrame()).toBe(false);
});

const OPAQUE_INDEX = 0;
const TRANSLUCENT_RED = 36;
const ROW_COLOURS_SRGB = Uint8Array.of(200, 0, 0, 252, 252, 252, 201, 26, 9, 0, 32, 160);
const ROW_COLOURS_ALPHA = Uint8Array.of(OPAQUE, TRANSLUCENT, TRANSLUCENT, TRANSLUCENT);
const ROW_Z_LDU = [0, 40, 80];
const ROW_COLOR_INDICES = [1, 2, 3];
const OPAQUE_Z_LDU = -200;
const EYE_DISTANCE_LDU = 1_000;

function brickWithStud(): PartAsset {
  return {
    ...part("brick", 20),
    studPrimitiveIndex: Uint8Array.of(0),
    studColors: Uint32Array.of(INHERIT_COLOR),
    studMatrices: Float32Array.from(IDENTITY),
  };
}

function matrixAtZ(z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z];
}

interface PlacedAlongZ {
  readonly z: number;
  readonly color: number;
  readonly studColor?: number;
}

function placedAlong(placed: ReadonlyArray<PlacedAlongZ>): ChunkInstances {
  const matrices = Float32Array.from(placed.flatMap(({ z }) => matrixAtZ(z)));
  const colorIndex = Uint16Array.from(placed, ({ color }) => color);
  return {
    originX: 0,
    originZ: 0,
    count: placed.length,
    partIndex: new Uint16Array(placed.length),
    colorIndex,
    matrices,
    studs: {
      count: placed.length,
      primitiveIndex: new Uint8Array(placed.length),
      colorIndex: Uint16Array.from(placed, ({ color, studColor }) => studColor ?? color),
      matrices,
    },
  };
}

function oneOpaqueAndARow(): ChunkInstances {
  return placedAlong([
    { z: OPAQUE_Z_LDU, color: OPAQUE_INDEX },
    ...ROW_Z_LDU.map((z, i) => ({ z, color: ROW_COLOR_INDICES[i] ?? OPAQUE_INDEX })),
  ]);
}

function drawnRow(
  backend: ThreeSceneBackend,
  mesh: ColorIndexedMesh,
  eyeZ: number,
): Array<[number, number]> {
  const camera = new PerspectiveCamera(40, 4 / 3, 20, 100_000);
  camera.position.set(0, EYE_DISTANCE_LDU / 4, eyeZ);
  camera.lookAt(0, 0, ROW_Z_LDU[1] ?? 0);
  camera.updateMatrixWorld();
  mesh.onBeforeRender(
    null as unknown as Parameters<Mesh["onBeforeRender"]>[0],
    backend["scene"],
    camera,
    mesh.geometry,
    materialOf(mesh),
    null as unknown as Parameters<Mesh["onBeforeRender"]>[5],
  );
  const placed = new Matrix4();
  return Array.from({ length: mesh.count }, (_, i) => [
    placed.fromArray(mesh.instanceMatrix.array, i * 16).elements[14] ?? 0,
    mesh.instanceColorIndex.array[i] ?? -1,
  ]);
}

it("draws a chunk's transparent parts back to front from either side, each with its own studs and colour index, and keeps an opaque part's studs in the stud stream", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [brickWithStud()], studPrimitives: [stud()] },
    colors: plasticColors(ROW_COLOURS_SRGB, ROW_COLOURS_ALPHA),
    ldrawColors: new Map([
      [RED, { srgb: 0xc80000, alpha: OPAQUE }],
      [TRANSLUCENT_RED, { srgb: 0xc91a09, alpha: TRANSLUCENT }],
    ]),
  });
  backend.setChunk(1, oneOpaqueAndARow());
  const children = backend["chunks"].get(1)?.group.children ?? [];
  const studMeshes = children.filter((child) => child instanceof StudMesh);
  const translucent = partMeshes(backend).find((mesh) => materialOf(mesh).transparent);
  if (!translucent) throw new Error("the chunk draws no translucent part");

  expect(
    studMeshes.map((mesh) => ({
      studs: mesh.geometry.instanceCount,
      translucent: mesh.material.transparent,
    })),
  ).toEqual([{ studs: 1, translucent: false }]);
  expect(translucent.geometry.index?.count).toBe(
    (triangle(20).groups[0]?.indices.length ?? 0) + stud().mesh.indices.length,
  );
  expect(drawnRow(backend, translucent, EYE_DISTANCE_LDU)).toEqual([
    [0, 1],
    [40, 2],
    [80, 3],
  ]);
  expect(drawnRow(backend, translucent, -EYE_DISTANCE_LDU)).toEqual([
    [80, 3],
    [40, 2],
    [0, 1],
  ]);
});

const ROW_SHIFT_LDU = 20;

it("draws a rebuilt chunk's transparent parts back to front from the instances it holds after the rebuild", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [brickWithStud()], studPrimitives: [stud()] },
    colors: plasticColors(ROW_COLOURS_SRGB, ROW_COLOURS_ALPHA),
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  });
  backend.setChunk(1, oneOpaqueAndARow());
  backend.setChunk(
    1,
    placedAlong([
      { z: OPAQUE_Z_LDU, color: OPAQUE_INDEX },
      ...ROW_Z_LDU.map((z, i) => ({
        z: z + ROW_SHIFT_LDU,
        color: ROW_COLOR_INDICES[i] ?? OPAQUE_INDEX,
      })),
    ]),
  );
  const translucent = partMeshes(backend).find((mesh) => materialOf(mesh).transparent);
  if (!translucent) throw new Error("the chunk draws no translucent part");

  expect(drawnRow(backend, translucent, -EYE_DISTANCE_LDU)).toEqual([
    [100, 3],
    [60, 2],
    [20, 1],
  ]);
});

const CHROME_INDEX = 2;
const CHROME_LOOK_SLOT = 2;
const CHROME_ROW_Z_LDU = [0, 40];
const OPAQUE_TRANSLUCENT_CHROME_SRGB = Uint8Array.of(200, 0, 0, 201, 26, 9, 0xce, 0xce, 0xce);

function partMeshes(backend: ThreeSceneBackend): ReadonlyArray<ColorIndexedMesh> {
  const children = backend["chunks"].get(1)?.group.children ?? [];
  return children.filter((child): child is ColorIndexedMesh => child instanceof ColorIndexedMesh);
}

function studsInStream(backend: ThreeSceneBackend): number {
  const children = backend["chunks"].get(1)?.group.children ?? [];
  return children
    .filter((child) => child instanceof StudMesh)
    .reduce((studs, mesh) => studs + mesh.geometry.instanceCount, 0);
}

function materialOf(mesh: Mesh): MeshStandardNodeMaterial {
  const material = mesh.material;
  if (Array.isArray(material)) throw new Error("a part mesh draws with one material");
  return material as MeshStandardNodeMaterial;
}

it("keeps an opaque chrome part in a later look slot out of the blending path: its studs stay in the stud stream, its body draws without them and it keeps its order", () => {
  const colors = plasticColors(
    OPAQUE_TRANSLUCENT_CHROME_SRGB,
    Uint8Array.of(OPAQUE, TRANSLUCENT, OPAQUE),
  );
  colors.finish[CHROME_INDEX] = finishIndexOf("chrome");
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [brickWithStud()], studPrimitives: [stud()] },
    colors,
    ldrawColors: new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  });
  backend.setChunk(1, placedAlong(CHROME_ROW_Z_LDU.map((z) => ({ z, color: CHROME_INDEX }))));
  const chrome = partMeshes(backend).find(
    (mesh) => materialOf(mesh).metalness === FINISH_LOOKS.chrome.metalness,
  );
  if (!chrome) throw new Error("the chunk draws no chrome part");

  expect({
    lookSlot: backend["colorLookSlot"][CHROME_INDEX],
    studsInStream: studsInStream(backend),
    bodyIndices: chrome.geometry.index?.count,
    transparent: materialOf(chrome).transparent,
    fromFront: drawnRow(backend, chrome, EYE_DISTANCE_LDU),
    fromBehind: drawnRow(backend, chrome, -EYE_DISTANCE_LDU),
  }).toEqual({
    lookSlot: CHROME_LOOK_SLOT,
    studsInStream: CHROME_ROW_Z_LDU.length,
    bodyIndices: triangle(20).groups[0]?.indices.length,
    transparent: false,
    fromFront: [
      [0, CHROME_INDEX],
      [40, CHROME_INDEX],
    ],
    fromBehind: [
      [0, CHROME_INDEX],
      [40, CHROME_INDEX],
    ],
  });
});

const TRANSLUCENT_RED_INDEX = 1;

function transRedFaceWithTransRedStud(): PartAsset {
  return {
    ...part("trans-red-face", 20),
    mesh: {
      ...triangle(20),
      groups: [{ ldrawColor: TRANSLUCENT_RED, indices: Uint32Array.of(0, 1, 2) }],
    },
    studPrimitiveIndex: Uint8Array.of(0),
    studColors: Uint32Array.of(TRANSLUCENT_RED),
    studMatrices: Float32Array.from(IDENTITY),
  };
}

it("draws a part's translucent fixed-colour face back to front with its translucent stud in the same geometry, once, and leaves that stud out of the stud stream", () => {
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [transRedFaceWithTransRedStud()], studPrimitives: [stud()] },
    colors: plasticColors(ROW_COLOURS_SRGB.slice(0, 6), Uint8Array.of(OPAQUE, TRANSLUCENT)),
    ldrawColors: new Map([[TRANSLUCENT_RED, { srgb: 0xc91a09, alpha: TRANSLUCENT }]]),
  });
  backend.setChunk(
    1,
    placedAlong(
      ROW_Z_LDU.map((z) => ({ z, color: OPAQUE_INDEX, studColor: TRANSLUCENT_RED_INDEX })),
    ),
  );
  const fixed = partMeshes(backend).find((mesh) => materialOf(mesh).transparent);
  if (!fixed) throw new Error("the chunk draws no translucent fixed-colour geometry");

  expect({
    studsInStream: studsInStream(backend),
    fixedIndices: fixed.geometry.index?.count,
    fromFront: drawnRow(backend, fixed, EYE_DISTANCE_LDU),
    fromBehind: drawnRow(backend, fixed, -EYE_DISTANCE_LDU),
  }).toEqual({
    studsInStream: 0,
    fixedIndices: (triangle(20).groups[0]?.indices.length ?? 0) + stud().mesh.indices.length,
    fromFront: [
      [0, OPAQUE_INDEX],
      [40, OPAQUE_INDEX],
      [80, OPAQUE_INDEX],
    ],
    fromBehind: [
      [80, OPAQUE_INDEX],
      [40, OPAQUE_INDEX],
      [0, OPAQUE_INDEX],
    ],
  });
});

const RESTING_ROW = [
  [0, 0],
  [CHUNK_LDU, 0],
  [2 * CHUNK_LDU, 0],
  [3 * CHUNK_LDU, 0],
  [4 * CHUNK_LDU, 0],
] as const;
const RESTING_POINTS = [
  { x: 1_700, z: 100 },
  { x: 1_900, z: 300 },
] as const;
const RESTING_EYE_RISE = 300;
const PANNED_AWAY_LDU = 200;
const ZOOMED_OUT_RISE = 1.3 * RESTING_EYE_RISE;

interface RestingPoint {
  readonly x: number;
  readonly z: number;
}

function viewOverRestingPoint(
  backend: ThreeSceneBackend,
  at: RestingPoint,
  panX: number,
  rise: number,
): void {
  const atX = at.x + panX;
  showView(backend, atX, rise, at.z + rise, atX, 0, at.z);
}

function restedShadowCamera(backend: ThreeSceneBackend) {
  drawUntilRest(backend);
  const sun: DirectionalLight = backend["sun"];
  sun.shadow.updateMatrices(sun);
  const camera = sun.shadow.camera;
  const originX: number = backend["renderOriginX"];
  const originZ: number = backend["renderOriginZ"];
  return {
    sides: [camera.left, camera.right, camera.bottom, camera.top],
    depth: [camera.near, camera.far],
    sunTarget: [
      sun.target.position.x + originX,
      sun.target.position.y,
      sun.target.position.z + originZ,
    ],
    stillAsking: backend.needsFrame(),
  };
}

it.each(RESTING_POINTS)(
  "rests at the same shadow camera in world space over ($x, $z) whether the view was opened there, panned back to it or zoomed in to it, whichever chunk each session's render origin is left in",
  (at) => {
    const opened = shadowedBackend(RESTING_ROW).backend;
    viewOverRestingPoint(opened, at, 0, RESTING_EYE_RISE);
    const openedThere = restedShadowCamera(opened);
    const panned = shadowedBackend(RESTING_ROW).backend;
    viewOverRestingPoint(panned, at, PANNED_AWAY_LDU, RESTING_EYE_RISE);
    restedShadowCamera(panned);
    viewOverRestingPoint(panned, at, 0, RESTING_EYE_RISE);
    const pannedBack = restedShadowCamera(panned);
    const zoomed = shadowedBackend(RESTING_ROW).backend;
    viewOverRestingPoint(zoomed, at, 0, ZOOMED_OUT_RISE);
    restedShadowCamera(zoomed);
    viewOverRestingPoint(zoomed, at, 0, RESTING_EYE_RISE);
    const zoomedIn = restedShadowCamera(zoomed);

    expect({ pannedBack, zoomedIn }).toEqual({ pannedBack: openedThere, zoomedIn: openedThere });
  },
);

const RAY_NDC_XS = [-1, -0.37, 0, 0.1, 0.83];
const RAY_NDC_YS = [-0.6, 0, 0.05, 1];

function threeRay(backend: ThreeSceneBackend, ndcX: number, ndcY: number): ReadonlyArray<number> {
  const viewed: PerspectiveCamera | OrthographicCamera = backend["camera"];
  const camera = viewed.clone();
  const originX: number = backend["renderOriginX"];
  const originZ: number = backend["renderOriginZ"];
  const point = new Vector3();
  if (camera instanceof OrthographicCamera) {
    point.set(ndcX, ndcY, -1).unproject(camera);
    const direction = camera.getWorldDirection(new Vector3());
    return [point.x + originX, point.y, point.z + originZ, direction.x, direction.y, direction.z];
  }
  point.set(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position).normalize();
  const eye = camera.position;
  return [eye.x + originX, eye.y, eye.z + originZ, point.x, point.y, point.z];
}

function raysUnlikeThree(backend: ThreeSceneBackend): ReadonlyArray<string> {
  const ray = new Float64Array(RAY_FLOATS);
  const ndc = new Float64Array(RAY_NDC_FLOATS);
  const sameAs = (expected: ReadonlyArray<number>) =>
    [...ray].every((value, index) => Object.is(value, expected[index]));
  const mismatches: string[] = [];
  for (const ndcX of RAY_NDC_XS) {
    for (const ndcY of RAY_NDC_YS) {
      const expected = threeRay(backend, ndcX, ndcY);
      backend.rayThrough(ndcX, ndcY, ray);
      if (!sameAs(expected)) mismatches.push(`rayThrough ${ndcX},${ndcY}`);
      ndc[RAY_NDC_X] = ndcX;
      ndc[RAY_NDC_Y] = ndcY;
      ray.fill(Number.NaN);
      backend.rayThroughNdc(ndc, ray);
      if (!sameAs(expected)) mismatches.push(`rayThroughNdc ${ndcX},${ndcY}`);
    }
  }
  return mismatches;
}

it("casts through a point on the screen, given as two numbers or as an NDC array, the ray three's unproject and camera direction give, bit for bit, away from the render origin and in the 2D plan", () => {
  const backend = new ThreeSceneBackend();
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  showView(backend, 70_000.25, 1800.5, -33_000.75, 69_500.5, 0, -32_400.25);
  const perspective = raysUnlikeThree(backend);
  showView(backend, 1234.5, 40_000, -987.25, 1234.5, 0, -986.25, 2750.5);
  const plan = raysUnlikeThree(backend);

  expect({ perspective, plan }).toEqual({ perspective: [], plan: [] });
});

const PLAN_HALF_HEIGHTS_LDU = [0.5, 20, 333.25, 2750.5, 100_000];
const PLAN_CANVASES: ReadonlyArray<readonly [number, number]> = [
  [640, 480],
  [1600, 900],
  [390, 844],
  [1, 1],
  [2560, 1080],
];
const PLAN_ZOOMS = [1, 0.25, 2.5];
const DEPTH_CONVENTIONS = [
  { coordinateSystem: WebGLCoordinateSystem, reversedDepth: false },
  { coordinateSystem: WebGLCoordinateSystem, reversedDepth: true },
  { coordinateSystem: WebGPUCoordinateSystem, reversedDepth: false },
  { coordinateSystem: WebGPUCoordinateSystem, reversedDepth: true },
] as const;

function bitwiseSame(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a.length === b.length && Array.from(a).every((value, index) => Object.is(value, b[index]));
}

function projectedUnlikeThree(camera: OrthographicCamera): boolean {
  const expected = camera.clone();
  Reflect.set(expected, "_reversedDepth", camera.reversedDepth);
  expected.updateProjectionMatrix();
  return (
    !bitwiseSame(camera.projectionMatrix.elements, expected.projectionMatrix.elements) ||
    !bitwiseSame(camera.projectionMatrixInverse.elements, expected.projectionMatrixInverse.elements)
  );
}

it("projects the 2D plan, matrix and inverse, exactly as three's OrthographicCamera.updateProjectionMatrix does over zooms, aspects, frustum sizes and depth conventions", () => {
  const backend = new ThreeSceneBackend();
  const plan: OrthographicCamera = backend["orthographic"];
  const mismatches: string[] = [];
  for (const { coordinateSystem, reversedDepth } of DEPTH_CONVENTIONS) {
    plan.coordinateSystem = coordinateSystem;
    Reflect.set(plan, "_reversedDepth", reversedDepth);
    for (const zoom of PLAN_ZOOMS) {
      plan.zoom = zoom;
      for (const [width, height] of PLAN_CANVASES) {
        backend.resize(width, height);
        for (const halfHeight of PLAN_HALF_HEIGHTS_LDU) {
          showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 1, halfHeight);
          if (projectedUnlikeThree(plan)) {
            mismatches.push(
              `${coordinateSystem} ${reversedDepth} ${zoom} ${width}x${height} ${halfHeight}`,
            );
          }
        }
      }
    }
  }

  expect(mismatches).toEqual([]);
});

function writtenAttributes(row: Object3D): ReadonlyArray<BufferAttribute> {
  if (row instanceof StudMesh) return [row.studTranslations, row.studBasisAndColorIndex];
  if (row instanceof ColorIndexedMesh) {
    return [
      row.instanceMatrix,
      row.instanceColorIndex,
      ...(row.instanceColor ? [row.instanceColor] : []),
    ];
  }
  return [];
}

function ghostRows(backend: ThreeSceneBackend): ReadonlyArray<Object3D> {
  const ghost: Object3D | undefined = backend["ghost"];
  return ghost?.children ?? [];
}

function attributeVersions(backend: ThreeSceneBackend): ReadonlyMap<BufferAttribute, number> {
  return new Map(
    ghostRows(backend).flatMap((row) =>
      writtenAttributes(row).map((attribute) => [attribute, attribute.version] as const),
    ),
  );
}

function sphereText(sphere: Sphere | null): string {
  return sphere
    ? `sphere at ${sphere.center.x},${sphere.center.y},${sphere.center.z} radius ${sphere.radius}`
    : "no sphere";
}

function materialText(material: Material | ReadonlyArray<Material>): string {
  return (Array.isArray(material) ? material : [material])
    .map((one) => `${one.type} opacity ${one.opacity}`)
    .join(", ");
}

function uploadText(row: Object3D, before: ReadonlyMap<BufferAttribute, number>): string {
  const stale = writtenAttributes(row).filter((attribute) => {
    const version = before.get(attribute);
    return version !== undefined && attribute.version <= version;
  });
  return stale.length === 0 ? "uploaded" : `${stale.length} attributes not uploaded`;
}

function amberText(row: Object3D, count: number): string {
  const amber: unknown = row.userData["pieceStageAmber"];
  return amber instanceof InstancedBufferAttribute
    ? `amber ${Array.from(amber.array.slice(0, count)).join(",")}`
    : "no amber";
}

function drawnGhost(
  backend: ThreeSceneBackend,
  before: ReadonlyMap<BufferAttribute, number> = new Map(),
): string[] {
  const drawn: string[] = [];
  for (const row of ghostRows(backend)) {
    if (!row.visible) continue;
    if (row instanceof InstancedMesh || row instanceof StudMesh) {
      const count = row instanceof StudMesh ? row.geometry.instanceCount : row.count;
      drawn.push(`${chunkRowText(row)}, ${amberText(row, count)}, ${uploadText(row, before)}`);
    }
  }
  const ghost: Object3D | undefined = backend["ghost"];
  const marks: ReadonlyArray<readonly [string, Object3D]> = [
    ["outline", backend["ghostOutline"]],
    ["footprint", backend["ghostFootprint"]],
  ];
  for (const [name, mark] of marks) {
    if (mark.visible && ghost && mark.parent === ghost) {
      drawn.push(`${name} at ${mark.matrix.elements.join(",")}`);
    }
  }
  return drawn;
}

function rebuiltThrough(
  backend: ThreeSceneBackend,
  models: ReadonlyArray<ChunkInstances>,
): ReadonlyArray<ReadonlyArray<string>> {
  return models.map((model) => {
    const before = attributeVersions(backend);
    backend.setGhost(model);
    return drawnGhost(backend, before);
  });
}

const PART_SPACING_LDU = 40;

function partsAlong(parts: ReadonlyArray<number>): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: parts.length,
    partIndex: Uint16Array.from(parts),
    colorIndex: new Uint16Array(parts.length),
    matrices: Float32Array.from(
      parts.flatMap((_, i) => [1, 0, 0, i * PART_SPACING_LDU, 0, 1, 0, 0, 0, 0, 1, 0]),
    ),
    studs: NO_STUDS,
  };
}

function studsAlong(xs: ReadonlyArray<number>): ChunkInstances {
  return {
    originX: 0,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(1),
    matrices: Float32Array.from(IDENTITY),
    studs: {
      count: xs.length,
      primitiveIndex: new Uint8Array(xs.length),
      colorIndex: Uint16Array.from(xs, (_, i) => i % 2),
      matrices: Float32Array.from(xs.flatMap((x) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0])),
    },
  };
}

it("draws a ghost rebuilt through models of more and fewer rows under a precise warning exactly as a fresh ghost of each model draws, its rows in the same order and its outline and footprint on its own box", () => {
  const models = [
    partsAlong([4]),
    partsAlong([0, 4]),
    MIXED,
    chunkWith([{ part: 1, tilted: true }]),
    chunkWith([{ part: 0 }, { part: 0 }, { part: 0, tilted: true }, { part: 4 }, { part: 4 }]),
    chunkWith([{ part: 2, voxelized: true }]),
  ];
  const preciseWarning: GhostVerdict = { tone: "warns", hit: null, precise: true, blockers: [] };
  const { backend } = tieredBackend();
  backend.setGhostVerdict(preciseWarning);

  const rebuilt = rebuiltThrough(backend, models);
  const fresh = models.map((model) => {
    const { backend: other } = tieredBackend();
    other.setGhostVerdict(preciseWarning);
    other.setGhost(model);
    return drawnGhost(other);
  });
  const boxesOf = (name: string) =>
    new Set(fresh.map((drawn) => drawn.find((line) => line.startsWith(`${name} at `)))).size;

  expect({
    rebuilt,
    outlineBoxes: boxesOf("outline"),
    footprintBoxes: boxesOf("footprint"),
  }).toEqual({
    rebuilt: fresh,
    outlineBoxes: 4,
    footprintBoxes: 3,
  });
});

it("draws a studded ghost rebuilt through models of more and fewer studs exactly as a fresh ghost of each model draws", () => {
  const models = [
    partsAndStudAt(0, 0),
    studsAlong([0, 20, 40]),
    studsAlong([60]),
    partsAndStudAt(0, 0),
  ];
  const backend = edgeBackend();

  const rebuilt = rebuiltThrough(backend, models);
  const fresh = models.map((model) => {
    const other = edgeBackend();
    other.setGhost(model);
    return drawnGhost(other);
  });

  expect(rebuilt).toEqual(fresh);
});

it("hides a held ghost's studs while any of its parts is still loading, also when the ghost's body is hidden and shown again, and shows them once the last part settles", () => {
  const backend = edgeBackend();
  const studsShown = () =>
    backend["ghostStudRows"].some((row) => row !== undefined && row.mesh.visible);
  backend.expectMesh(0);
  backend.setGhost(partsAndStudAt(0, 0));

  const waiting = studsShown();
  backend["showGhostBody"](false);
  backend["showGhostBody"](true);
  const shownAgain = studsShown();
  backend.settleMissingMesh(0);

  expect({ waiting, shownAgain, settled: studsShown() }).toEqual({
    waiting: false,
    shownAgain: false,
    settled: true,
  });
});

it("disposes no geometry that shares a buffer with a chunk's meshes while the ghost outgrows its stud rows", () => {
  const backend = edgeBackend();
  backend.forceTier("near");
  backend.setChunk(MIDDLE_CHUNK_KEY, partsAndStudAt(0, 0));
  const chunks: Map<number, { readonly group: Object3D }> = backend["chunks"];
  const chunkGroup = chunks.get(MIDDLE_CHUNK_KEY)?.group;
  if (!chunkGroup) throw new Error("the chunk wasn't drawn");
  const chunkBuffers = new Set<unknown>(
    renderablesUnder(chunkGroup).flatMap(({ geometry }) => [
      geometry.index,
      ...Object.values(geometry.attributes),
    ]),
  );
  const disposed: BufferGeometry[] = [];
  const dispose = vi
    .spyOn(BufferGeometry.prototype, "dispose")
    .mockImplementation(function recorded(this: BufferGeometry) {
      disposed.push(this);
    });

  for (const model of [
    partsAndStudAt(0, 0),
    studsAlong([0, 20, 40]),
    studsAlong([0, 20, 40, 60, 80, 100, 120]),
    partsAndStudAt(0, 0),
  ]) {
    backend.setGhost(model);
  }
  dispose.mockRestore();

  expect(
    disposed.filter(
      (geometry) =>
        chunkBuffers.has(geometry.index) ||
        Object.values(geometry.attributes).some((attribute) => chunkBuffers.has(attribute)),
    ),
  ).toEqual([]);
});

function fixedColourPart(ldrawColor: number): PartAsset {
  return {
    ...part("a", 20),
    mesh: {
      ...triangle(20),
      groups: [{ ldrawColor, indices: Uint32Array.of(0, 1, 2) }],
    },
  };
}

function fixedColourBackend(ldrawColor: number): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts: [fixedColourPart(ldrawColor)], studPrimitives: [] },
    colors: plasticColors(Uint8Array.of(200, 0, 0), Uint8Array.of(OPAQUE)),
    ldrawColors: new Map([
      [RED, { srgb: 0xc80000, alpha: OPAQUE }],
      [TRANSLUCENT_RED, { srgb: 0xc80000, alpha: TRANSLUCENT }],
    ]),
  });
  return backend;
}

it("draws a held ghost whose part turns from an opaque fixed colour to a translucent one exactly as a fresh ghost of the translucent part draws", () => {
  const model = partsAlong([0, 0]);
  const backend = fixedColourBackend(RED);
  backend.setGhost(model);
  const before = attributeVersions(backend);

  backend.setPartMeshes([{ index: 0, level: "detailed", part: fixedColourPart(TRANSLUCENT_RED) }]);
  const fresh = fixedColourBackend(TRANSLUCENT_RED);
  fresh.setGhost(model);

  expect(drawnGhost(backend, before)).toEqual(drawnGhost(fresh));
});

it("redraws the shadow map when a model held back for a mesh appears without it because the mesh can't be loaded", () => {
  const shadowed = shadowedBackend([]);
  const { backend } = shadowed;
  backend.expectMesh(1);
  backend.setChunk(1, { ...chunkWith([{ part: 0 }, { part: 1 }]), owners: Uint32Array.of(1, 1) });
  showView(backend, ...TOWN_VIEW);
  while (backend.needsFrame()) shadowMapRedrawn(shadowed);

  backend.settleMissingMesh(1);

  expect(shadowMapRedrawn(shadowed)).toBe(true);
});

it("draws a held ghost whose colour changes look in place exactly as a fresh ghost draws", () => {
  const model: ChunkInstances = {
    originX: 0,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(1),
    matrices: Float32Array.from(IDENTITY),
    studs: {
      count: 1,
      primitiveIndex: Uint8Array.of(0),
      colorIndex: Uint16Array.of(1),
      matrices: Float32Array.from(IDENTITY),
    },
  };
  const backend = edgeBackend(TRANSLUCENT);
  backend.forceTier("near");
  backend.setGhost(model);
  const before = attributeVersions(backend);
  backend.setColors(
    plasticColors(TWO_COLOURS_SRGB, Uint8Array.of(OPAQUE, 64)),
    new Map([[RED, { srgb: 0xc80000, alpha: OPAQUE }]]),
  );
  const fresh = edgeBackend(64);
  fresh.forceTier("near");
  fresh.setGhost(model);

  expect(drawnGhost(backend, before)).toEqual(drawnGhost(fresh));
});

it("keeps in its row order only the meshes the shown ghost draws, after a ghost of fewer rows and after a palette change", () => {
  const { backend } = tieredBackend();
  const rowOrder = (): ReadonlyArray<Object3D | undefined> => backend["ghostRowOrder"];
  const notShown = (): ReadonlyArray<Object3D> =>
    rowOrder().filter(
      (mesh): mesh is Object3D =>
        mesh !== undefined && !(mesh.visible && mesh.parent === backend["ghost"]),
    );

  backend.setGhost(MIXED);
  const shownForMixed = rowOrder().filter((mesh) => mesh !== undefined).length;
  backend.setGhost(chunkWith([{ part: 1, tilted: true }]));
  const afterFewerRows = notShown();
  backend.setPalette(palette(PARTS));

  expect({
    shownForMixed,
    afterFewerRows,
    afterPaletteChange: rowOrder().length,
  }).toEqual({ shownForMixed: 4, afterFewerRows: [], afterPaletteChange: 0 });
});

it("draws a ghost rebuilt between two sets of marks exactly as a fresh ghost with each set draws, its stage amber included", () => {
  const refusedFirst = {
    sprites: [],
    parts: Uint8Array.of(GHOST_PART_REFUSED, GHOST_PART_PLAIN),
    studs: Uint8Array.of(GHOST_PART_REFUSED),
  };
  const refusedSecond = {
    sprites: [],
    parts: Uint8Array.of(GHOST_PART_PLAIN, GHOST_PART_REFUSED),
    studs: Uint8Array.of(GHOST_PART_PLAIN),
  };
  const markSets = [refusedFirst, refusedSecond, refusedFirst];
  const backend = edgeBackend();

  const rebuilt = markSets.map((glyphs) => {
    const before = attributeVersions(backend);
    backend.setGhost(partsAndStudAt(0, 0), null, glyphs);
    return drawnGhost(backend, before);
  });
  const fresh = markSets.map((glyphs) => {
    const other = edgeBackend();
    other.setGhost(partsAndStudAt(0, 0), null, glyphs);
    return drawnGhost(other);
  });

  expect(rebuilt).toEqual(fresh);
});

const CULLING_GRID = 4;
const NO_CLIPPING = null as unknown as Parameters<StandardDrawingPipeline["project"]>[4];

function chunkGrid(backend: ThreeSceneBackend): void {
  for (let x = 0; x < CULLING_GRID; x++) {
    for (let z = 0; z < CULLING_GRID; z++) {
      const instances = (x + z) % 2 === 1 ? chunkOf(0) : studsAndPartsAt(AS_PLACED);
      backend.setChunk(1 + x * CULLING_GRID + z, {
        ...instances,
        originX: x * CHUNK_LDU,
        originZ: z * CHUNK_LDU,
      });
    }
  }
}

function projected(
  pipeline: StandardDrawingPipeline,
  backend: ThreeSceneBackend,
  camera: Camera,
): number[] {
  const scene: Scene = backend["scene"];
  const drawn: number[] = [];
  pipeline.renderer = { sortObjects: false } as unknown as WebGPURenderer;
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  pipeline.begin(camera, { frustumArray: null });
  const list = { push: (object: Object3D) => drawn.push(object.id), pushLight: () => undefined };
  pipeline.project(scene, camera, 0, list, NO_CLIPPING);
  return drawn;
}

function lowView(): Camera {
  const camera = new PerspectiveCamera(30, VIEW_WIDTH_PX / VIEW_HEIGHT_PX, 10, 100_000);
  camera.position.set(CHUNK_LDU / 2, 400, -300);
  camera.lookAt(CHUNK_LDU / 2, 0, 2 * CHUNK_LDU);
  return camera;
}

const EDGE_SWEEP_LDU = 4;
const EDGE_SWEEP_STEPS = 30;
const NARROW_HALF_WIDTH_LDU = 200;

function edgeSweep(): Camera[] {
  return Array.from({ length: EDGE_SWEEP_STEPS }, (_, step) => {
    const edgeX = CHUNK_LDU - 20 + step * EDGE_SWEEP_LDU;
    const camera = new OrthographicCamera(
      -NARROW_HALF_WIDTH_LDU,
      NARROW_HALF_WIDTH_LDU,
      CHUNK_LDU,
      -CHUNK_LDU,
      1,
      20_000,
    );
    camera.up.set(0, 0, -1);
    camera.position.set(edgeX + NARROW_HALF_WIDTH_LDU, 5_000, CHUNK_LDU);
    camera.lookAt(edgeX + NARROW_HALF_WIDTH_LDU, 0, CHUNK_LDU);
    return camera;
  });
}

function sunOver(): Camera {
  const camera = new OrthographicCamera(-CHUNK_LDU, CHUNK_LDU, CHUNK_LDU, -CHUNK_LDU, 1, 20_000);
  camera.position.set(CHUNK_LDU, 5_000, CHUNK_LDU);
  camera.lookAt(1.2 * CHUNK_LDU, 0, 0.8 * CHUNK_LDU);
  return camera;
}

it.each([
  { tiering: "untiered", tier: null },
  { tiering: "at the near tier", tier: "near" },
  { tiering: "at the mid tier", tier: "mid" },
  { tiering: "at the far tier", tier: "far" },
] as const)(
  "draws, for a low view camera, an overhead camera like the sun's and overhead cameras whose edge sweeps across a chunk's rows, exactly the rows three.js's own culling draws when it tests each row alone, with some chunks wholly out of view, $tiering",
  ({ tier }) => {
    const backend = tier === null ? untieredBackend() : edgeBackend();
    if (tier !== null) {
      backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 8) }]);
      backend.forceTier(tier);
    }
    chunkGrid(backend);
    const chunks: Map<number, { group: Object3D }> = backend["chunks"];
    const groupsDrawing = (drawn: ReadonlyArray<number>): number =>
      [...chunks.values()].filter(({ group }) =>
        group.children.some((row) => drawn.includes(row.id)),
      ).length;

    const cameras = [lowView(), sunOver(), ...edgeSweep()];
    const standard = cameras.map((camera) =>
      projected(new StandardDrawingPipeline(), backend, camera),
    );
    const lowViewChunks = groupsDrawing(standard[0] ?? []);
    const sweptRowCounts = new Set(standard.slice(2).map((drawn) => drawn.length));

    expect({
      culled: cameras.map((camera) =>
        projected(new ChunkCullingPipeline(backend["drawnParts"]), backend, camera),
      ),
      lowViewLeavesChunksOut: lowViewChunks > 0 && lowViewChunks < CULLING_GRID * CULLING_GRID,
      sweepCrossesRows: sweptRowCounts.size > 1,
    }).toEqual({ culled: standard, lowViewLeavesChunksOut: true, sweepCrossesRows: true });
  },
);

function overheadAt(x: number, z: number): Camera {
  const camera = new OrthographicCamera(-200, 200, 200, -200, 1, 20_000);
  camera.up.set(0, 0, -1);
  camera.position.set(x, 5_000, z);
  camera.lookAt(x, 0, z);
  return camera;
}

it("has a train put on the track while the 2D plan is shown cast and receive shadows once the 3D view is back", () => {
  const { backend } = shadowedBackend(TOWN_CHUNKS);
  const stats = frameStats();
  showView(backend, ...TOWN_VIEW, CLOSE_PLAN_HALF_HEIGHT_LDU);
  backend.renderFrame(stats);
  backend.setVehicle(0, chunkOf(0));
  backend.renderFrame(stats);
  showView(backend, ...TOWN_VIEW);
  backend.renderFrame(stats);

  const shading: boolean[][] = [];
  backend["vehicles"].get(0)?.group.traverse((object) => {
    if (object instanceof Mesh) shading.push([object.castShadow, object.receiveShadow]);
  });
  expect(shading).toEqual([[true, true]]);
});

it("casts every part's shadow from its sunlit faces, since a mid shell has no underside to cast one", () => {
  const { backend } = shadowedBackend(TOWN_CHUNKS);
  backend.setVehicle(0, chunkOf(0));
  backend.renderFrame(frameStats());

  const sides = new Set<number | null>();
  backend["scene"].traverse((object) => {
    if (!(object instanceof Mesh) || !object.castShadow) return;
    for (const material of [object.material].flat()) sides.add(material.shadowSide);
  });
  expect([...sides]).toEqual([FrontSide]);
});

it("keeps a vehicle's place, turn and tilt when one of its parts gets another mesh", () => {
  const backend = untieredBackend();
  backend.setVehicle(1, chunkOf(0));
  backend.setVehiclePose(1, 640, 8, 320, 0.7, 0.1, 0.05);
  const placed = () => {
    const vehicles: Map<number, { group: Object3D }> = backend["vehicles"];
    const group = vehicles.get(1)?.group;
    if (!group) throw new Error("the vehicle is not placed");
    return { group, position: group.position.toArray(), rotation: group.rotation.toArray() };
  };
  const before = placed();

  backend.setPartMeshes([{ index: 0, level: "detailed", part: part("a", 40) }]);

  const after = placed();
  expect(after.group).not.toBe(before.group);
  expect(after.position).toEqual(before.position);
  expect(after.rotation).toEqual(before.rotation);
});

const OFFSET_BODY_LDU = 600;

it("draws a vehicle's rows where its pose moves and turns them, not where its model was built, and a quarter-turned body far from the vehicle's origin exactly where three.js's own culling draws it", () => {
  const backend = untieredBackend();
  backend.setVehicle(1, studsAndPartsAt(AS_PLACED));
  backend.setVehiclePose(1, 2 * CHUNK_LDU, 8, CHUNK_LDU, 0.7);
  backend.setVehicle(2, {
    ...chunkOf(0),
    matrices: Float32Array.from(translatedX(IDENTITY, OFFSET_BODY_LDU)),
  });
  backend.setVehiclePose(2, 4 * CHUNK_LDU, 8, CHUNK_LDU, Math.PI / 2);
  const vehicles: Map<number, { body: { group: Object3D } }> = backend["vehicles"];
  const rowsOf = (vehicle: number): Set<number> =>
    new Set(vehicles.get(vehicle)?.body.group.children.map((row) => row.id));
  const rowsDrawn = (
    pipeline: StandardDrawingPipeline,
    vehicle: number,
    x: number,
    z: number,
  ): number => {
    const rows = rowsOf(vehicle);
    return projected(pipeline, backend, overheadAt(x, z)).filter((id) => rows.has(id)).length;
  };
  const bothCullings = (x: number, z: number) => ({
    chunkCulling: rowsDrawn(new ChunkCullingPipeline(backend["drawnParts"]), 2, x, z),
    threeJs: rowsDrawn(new StandardDrawingPipeline(), 2, x, z),
  });
  const turnedBodyRows = rowsOf(2).size;

  expect({
    atPose: rowsDrawn(new ChunkCullingPipeline(backend["drawnParts"]), 1, 2 * CHUNK_LDU, CHUNK_LDU),
    atModelOrigin: rowsDrawn(new ChunkCullingPipeline(backend["drawnParts"]), 1, 0, 0),
    overTurnedBody: bothCullings(4 * CHUNK_LDU, CHUNK_LDU + OFFSET_BODY_LDU),
    overEmptyGround: bothCullings(4 * CHUNK_LDU + OFFSET_BODY_LDU, CHUNK_LDU),
  }).toEqual({
    atPose: rowsOf(1).size,
    atModelOrigin: 0,
    overTurnedBody: { chunkCulling: turnedBodyRows, threeJs: turnedBodyRows },
    overEmptyGround: { chunkCulling: 0, threeJs: 0 },
  });
});

const WELL_PAST_REST_MS = 1_000;
const SEE_THROUGH_INDEX = 2;
const PLAIN_AND_SEE_THROUGH_SRGB = Uint8Array.of(200, 0, 0, 0, 0, 200, 201, 26, 9);
const EDGE_ID_MODULUS = 2048;
const HELD_ITEM = 7;
const MOST_MERGED_BYTES = 64_000_000;
const MOST_MERGED_VEHICLE_BYTES = 24_000_000;
const HEAVY_TRIANGLES = 550;
const HEAVY_PARTS = 40;
const HEAVY_VEHICLES = 13;
const MOST_MERGING_FRAMES = 60;
const HEAVY_ROW_CHUNKS = 30;
const HEAVY_ROW_CHUNKS_APART_LDU = CHUNK_LDU / 8;
const HEAVY_ROW_LEAVES_MID_LDU = 11 * CHUNK_LDU;
const HEAVY_SQUARE_CHUNKS = 6;
const HEAVY_SQUARE_VIEW_RISE = 3_000;
const HALF_FITTING_CHUNKS = 20;
const SMALL_ROW_CHUNKS_PAST_BIG_SHARE = 22;
const HEAVY_NEIGHBOUR_LDU = 4.5 * CHUNK_LDU;
const CLOSE_TO_HEAVY_CHUNK_LDU = 300;
const OUT_OF_SIGHT_LDU = 1_000 * CHUNK_LDU;

const CLEAR_RED = 36;
const FIXED_COLOR_FLAG = 0x8000_0000;

function printedPart(id: string, size: number): PartAsset {
  const { positions, normals } = triangle(size);
  return {
    ...part(id, size),
    mesh: {
      positions: Float32Array.from([...positions, ...positions, ...positions], (value, i) =>
        i % 3 === 2 ? value + Math.floor(i / positions.length) : value,
      ),
      normals: Float32Array.of(...normals, ...normals, ...normals),
      groups: [INHERIT_COLOR, RED, CLEAR_RED].map((ldrawColor, group) => ({
        ldrawColor,
        indices: Uint32Array.of(0, 1, 2).map((vertex) => vertex + group * 3),
      })),
    },
  };
}

function headlessWebGLRenderer(): WebGLRenderer {
  const canvas = Object.assign(new EventTarget(), {
    width: 1,
    height: 1,
    clientWidth: 1,
    clientHeight: 1,
    style: { display: "" },
    getContext: () => context,
  });
  const values = new Map<PropertyKey, unknown>([
    ["canvas", canvas],
    ["drawingBufferWidth", 1],
    ["drawingBufferHeight", 1],
    ["VERSION", 7938],
    ["SHADING_LANGUAGE_VERSION", 35724],
    ["getExtension", () => null],
    ["getSupportedExtensions", () => []],
    [
      "getParameter",
      (parameter: number) =>
        parameter === 7938 ? "WebGL 2.0" : parameter === 35724 ? "WebGL GLSL ES 3.00" : 16,
    ],
    [
      "getContextAttributes",
      () => ({ alpha: false, antialias: false, depth: true, stencil: false }),
    ],
    ["getShaderPrecisionFormat", () => ({ precision: 23, rangeMin: 127, rangeMax: 127 })],
    ["isContextLost", () => false],
  ]);
  const context: unknown = new Proxy(
    {},
    {
      get: (_target, key) => {
        if (values.has(key)) return values.get(key);
        if (typeof key === "string" && /^[A-Z0-9_]+$/.test(key)) return 1;
        return () => ({});
      },
    },
  );
  vi.stubGlobal("document", { createElementNS: () => canvas });
  try {
    return new WebGLRenderer();
  } finally {
    vi.unstubAllGlobals();
  }
}

function restingBackend(
  parts: ReadonlyArray<PartAsset> = [part("a", 20), printedPart("b", 30)],
): ThreeSceneBackend {
  const backend = restingBackendBeforeFarStuds(parts);
  backend.setFarStuds([stud()]);
  return backend;
}

function restingBackendBeforeFarStuds(parts: ReadonlyArray<PartAsset>): ThreeSceneBackend {
  vi.useFakeTimers({ toFake: ["performance"] });
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    detailed: { parts, studPrimitives: [stud()] },
    colors: plasticColors(PLAIN_AND_SEE_THROUGH_SRGB, Uint8Array.of(OPAQUE, OPAQUE, TRANSLUCENT)),
    ldrawColors: new Map([
      [RED, { srgb: 0xc91a09, alpha: OPAQUE }],
      [CLEAR_RED, { srgb: 0xc91a09, alpha: TRANSLUCENT }],
    ]),
  });
  backend.resize(VIEW_WIDTH_PX, VIEW_HEIGHT_PX);
  backend["renderer"] = {
    info: { reset: () => undefined, render: { drawCalls: 0, triangles: 0 } },
    render: () => undefined,
  } as unknown as WebGPURenderer;
  backend.forceTier("mid");
  return backend;
}

function handedAndSeeThroughChunk(owner = 0): ChunkInstances {
  const placed = [...HANDED_TRANSFORMS, ...HANDED_TRANSFORMS, translatedX(IDENTITY, 240)];
  const last = placed.length - 1;
  const { studs } = handedChunk();
  return {
    originX: 0,
    originZ: 0,
    count: placed.length,
    partIndex: Uint16Array.from(placed, (_, i) => (i < HANDED_TRANSFORMS.length ? 0 : 1)),
    colorIndex: Uint16Array.from(placed, (_, i) => (i === last ? SEE_THROUGH_INDEX : i % 2)),
    matrices: Float32Array.from(placed.flat()),
    owners: new Uint32Array(placed.length).fill(owner),
    studs,
    studOwners: new Uint32Array(studs.count).fill(owner),
  };
}

function partlyVoxelizedChunk(originX = 0): ChunkInstances {
  const chunk = { ...handedAndSeeThroughChunk(), originX };
  return {
    ...chunk,
    voxelized: Uint8Array.from(chunk.partIndex, (shape) => (shape === 0 ? 1 : 0)),
  };
}

function rest(backend: ThreeSceneBackend): void {
  backend.renderFrame(frameStats());
  vi.advanceTimersByTime(WELL_PAST_REST_MS);
  backend.renderFrame(frameStats());
}

function mergedFrameByFrame(backend: ThreeSceneBackend, mostFrames: number): number[] {
  drawUntilRest(backend);
  vi.advanceTimersByTime(WELL_PAST_REST_MS);
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => ++now);
  const merged: number[] = [];
  while (backend.needsFrame() && merged.length < mostFrames) {
    backend.renderFrame(frameStats());
    merged.push(mergedMeshes(backend).length);
  }
  clock.mockRestore();
  return merged;
}

function shownMeshes(group: Object3D): Mesh[] {
  return group.children.filter((child) => child instanceof Mesh).filter(({ visible }) => visible);
}

function chunkMeshes(backend: ThreeSceneBackend): Mesh[] {
  return shownMeshes(placedRecord(backend).group);
}

function isMergedMesh(object: Object3D): boolean {
  return isJoinedMesh(object) && materialOf(object).opacity === 1;
}

function isJoinedMesh(object: Object3D): object is Mesh {
  return object instanceof Mesh && !(object instanceof InstancedMesh || object instanceof StudMesh);
}

function mergedMeshes(backend: ThreeSceneBackend): Mesh[] {
  const chunks: Map<number, PlacedRecord> = backend["chunks"];
  return Array.from(chunks.values())
    .flatMap(({ group }) => shownMeshes(group))
    .filter(isMergedMesh);
}

function outlineIdText(edgeId: number, instance: number): string {
  const slotOffset = edgeId % EDGE_ID_MODULUS;
  return `${Math.floor(edgeId / EDGE_ID_MODULUS)}/${(instance + slotOffset) % EDGE_ID_MODULUS}`;
}

function vectorText(vector: Vector3): string {
  return vector
    .toArray()
    .map((value) => (Math.round(value * 1e4) / 1e4 + 0).toString())
    .join(" ");
}

function cornersText(
  geometry: BufferGeometry,
  matrix: Matrix4,
  lookOf: (vertex: number) => string,
): string[] {
  const { index } = geometry;
  if (!index) throw new Error("drawn geometry has no index");
  const positions = geometry.getAttribute("position");
  const normals = geometry.getAttribute("normal");
  const normalMatrix = new Matrix3().getNormalMatrix(matrix);
  const drawn = Math.min(index.count, geometry.drawRange.count);
  const corners = Array.from({ length: drawn }, (_, c) => {
    const vertex = index.getX(c);
    const at = new Vector3().fromBufferAttribute(positions, vertex).applyMatrix4(matrix);
    const normal = new Vector3()
      .fromBufferAttribute(normals, vertex)
      .applyNormalMatrix(normalMatrix);
    return `${vectorText(at)} facing ${vectorText(normal)} ${lookOf(vertex)}`;
  });
  return Array.from({ length: corners.length / 3 }, (_, t) =>
    corners.slice(t * 3, t * 3 + 3).join(", "),
  );
}

function fixedColorText(geometry: BufferGeometry, vertex: number): string {
  const color = new Color().fromBufferAttribute(geometry.getAttribute("color"), vertex);
  return `of its own #${color.getHexString(SRGBColorSpace)}`;
}

function mergedColorText(color: number): string {
  if (color < FIXED_COLOR_FLAG) return `colour ${color}`;
  return `of its own #${(color - FIXED_COLOR_FLAG).toString(16).padStart(6, "0")}`;
}

function drawnPartTriangles(meshes: ReadonlyArray<Mesh>): string[] {
  return meshes
    .flatMap((mesh) => {
      if (mesh instanceof StudMesh) return [];
      if (mesh instanceof ColorIndexedMesh) {
        return Array.from({ length: mesh.count }, (_, i) => {
          const matrix = new Matrix4().fromArray(mesh.instanceMatrix.array, i * 16);
          const id = `id ${outlineIdText(edgeIdOf(mesh), i)}`;
          return cornersText(mesh.geometry, matrix, (vertex) =>
            mesh.geometry.hasAttribute("color")
              ? `${fixedColorText(mesh.geometry, vertex)} ${id}`
              : `colour ${mesh.instanceColorIndex.getX(i)} ${id}`,
          );
        }).flat();
      }
      const looks = mesh.geometry.getAttribute("mergedColorAndEdge");
      return cornersText(
        mesh.geometry,
        new Matrix4(),
        (vertex) =>
          `${mergedColorText(looks.getX(vertex))} id ${outlineIdText(looks.getY(vertex), 0)}`,
      );
    })
    .toSorted();
}

function drawnKinds(meshes: ReadonlyArray<Mesh>) {
  const rows = meshes.filter((mesh) => mesh instanceof ColorIndexedMesh);
  return {
    merged: meshes.filter(isMergedMesh).length,
    joinedGlass: meshes.filter(isJoinedMesh).filter((mesh) => materialOf(mesh).opacity < 1).length,
    plainRows: rows.filter((mesh) => !materialOf(mesh).transparent).length,
    seeThroughRows: rows.filter((mesh) => materialOf(mesh).transparent).length,
    studRows: meshes.filter((mesh) => mesh instanceof StudMesh).length,
  };
}

function heavyPart(id: string): PartAsset {
  const vertices = Array.from({ length: HEAVY_TRIANGLES * 3 }, (_, v) => v);
  return {
    ...part(id, 20),
    mesh: {
      positions: Float32Array.from(vertices.flatMap((v) => [v % 20, (v * 7) % 20, (v * 3) % 20])),
      normals: Float32Array.from(vertices.flatMap(() => [0, 0, 1])),
      groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.from(vertices) }],
    },
  };
}

function geometryBytes(geometry: BufferGeometry): number {
  const attributes = [geometry.getAttribute("position"), geometry.getAttribute("normal")];
  return [geometry.index, ...attributes, geometry.getAttribute("mergedColorAndEdge")].reduce(
    (bytes, attribute) => bytes + (attribute?.array.byteLength ?? 0),
    0,
  );
}

const CLEAR_ROW = [
  { shape: 0, z: 0 },
  { shape: 1, z: 40 },
  { shape: 0, z: 80 },
  { shape: 1, z: 120 },
];

function clearRow(placed = CLEAR_ROW, color = SEE_THROUGH_INDEX): ChunkInstances {
  return {
    ...placedAlong(placed.map(({ z }) => ({ z, color }))),
    partIndex: Uint16Array.from(placed, ({ shape }) => shape),
    studs: NO_STUDS,
  };
}

function joinedGlass(backend: ThreeSceneBackend): Mesh[] {
  return chunkMeshes(backend)
    .filter(isJoinedMesh)
    .filter((mesh) => materialOf(mesh).opacity < 1);
}

function drawnDepths(backend: ThreeSceneBackend, mesh: Mesh, eyeZ: number): number[] {
  const camera = new PerspectiveCamera(40, 4 / 3, 20, 100_000);
  camera.position.set(0, EYE_DISTANCE_LDU / 4, eyeZ);
  camera.updateMatrixWorld();
  mesh.onBeforeRender(
    null as unknown as Parameters<Mesh["onBeforeRender"]>[0],
    backend["scene"],
    camera,
    mesh.geometry,
    materialOf(mesh),
    null as unknown as Parameters<Mesh["onBeforeRender"]>[5],
  );
  const { index } = mesh.geometry;
  const positions = mesh.geometry.getAttribute("position");
  return Array.from({ length: (index?.count ?? 0) / 3 }, (_, t) =>
    positions.getZ(index?.getX(t * 3) ?? 0),
  );
}

describe("a chunk's see-through parts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws parts of two kinds that stand in turn as one mesh in the first frame, back to front from either side", () => {
    const backend = restingBackend([part("a", 20), part("b", 30)]);
    backend.setChunk(1, clearRow());
    const before = drawnPartTriangles(chunkMeshes(backend));

    backend.renderFrame(frameStats());

    const drawn = chunkMeshes(backend);
    const [glass] = joinedGlass(backend);
    if (!glass) throw new Error("the see-through parts weren't joined");
    const after = drawnPartTriangles(drawn);
    expect(drawn).toEqual([glass]);
    expect(after).toEqual(before);
    expect({
      waits: backend.needsFrame(),
      fromFront: drawnDepths(backend, glass, EYE_DISTANCE_LDU),
      fromBehind: drawnDepths(backend, glass, -EYE_DISTANCE_LDU),
      fromAmong: drawnDepths(backend, glass, 60),
    }).toEqual({
      waits: false,
      fromFront: [0, 40, 80, 120],
      fromBehind: [120, 80, 40, 0],
      fromAmong: [0, 120, 80, 40],
    });
  });

  it("leaves a part that is alone in its transparency, and more parts than it can keep in order, in their own rows", () => {
    const alone = restingBackend([part("a", 20), part("b", 30)]);
    alone.setChunk(1, clearRow(CLEAR_ROW.filter(({ shape }) => shape === 0)));
    alone.renderFrame(frameStats());
    const crowded = restingBackend([part("a", 20), part("b", 30)]);
    const crowd = Array.from({ length: 1_000 }, (_, i) => ({ shape: i % 2, z: i }));
    crowded.setChunk(1, clearRow(crowd));
    crowded.renderFrame(frameStats());

    expect([alone, crowded].map((backend) => drawnKinds(chunkMeshes(backend)))).toEqual([
      { merged: 0, joinedGlass: 0, plainRows: 0, seeThroughRows: 1, studRows: 0 },
      { merged: 0, joinedGlass: 0, plainRows: 0, seeThroughRows: 2, studRows: 0 },
    ]);
  });

  it("stay joined when the chunk goes from mid to near and back with the same meshes, and are joined afresh, freeing the old mesh once, when it is edited", () => {
    const backend = restingBackend([part("a", 20), part("b", 30)]);
    backend.setChunk(1, clearRow());
    backend.renderFrame(frameStats());
    const [atMid] = joinedGlass(backend);
    if (!atMid) throw new Error("the see-through parts weren't joined");
    const disposed = vi.fn<() => void>();
    atMid.geometry.addEventListener("dispose", disposed);
    backend.forceTier("near");
    backend.renderFrame(frameStats());
    const near = joinedGlass(backend);
    backend.forceTier("mid");
    backend.renderFrame(frameStats());
    const back = joinedGlass(backend);
    const beforeEdit = disposed.mock.calls.length;

    backend.setChunk(1, clearRow(CLEAR_ROW.slice(1)));
    const rows = drawnKinds(chunkMeshes(backend));
    backend.renderFrame(frameStats());

    const [edited] = joinedGlass(backend);
    expect({ near, back, beforeEdit, disposed: disposed.mock.calls.length, rows }).toEqual({
      near: [atMid],
      back: [atMid],
      beforeEdit: 0,
      disposed: 1,
      rows: { merged: 0, joinedGlass: 0, plainRows: 0, seeThroughRows: 2, studRows: 0 },
    });
    expect(edited && drawnDepths(backend, edited, EYE_DISTANCE_LDU)).toEqual([40, 80, 120]);
  });
});

describe("a chunk whose rows have rested", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<ChunkTier>(["near", "mid"])(
    "draws its plain parts and their fixed-colour faces at %s as one mesh with the same triangles, facing, colours and outline ids, mirrored or not, its see-through parts and faces as another, and its studs in their own rows",
    (tier) => {
      const backend = restingBackend();
      backend.forceTier(tier);
      backend.setChunk(1, handedAndSeeThroughChunk());
      const rows = chunkMeshes(backend);
      const before = { kinds: drawnKinds(rows), triangles: drawnPartTriangles(rows) };

      rest(backend);

      expect(before.kinds.plainRows).toBeGreaterThan(1);
      expect(before.kinds.seeThroughRows).toBeGreaterThan(1);
      const drawn = chunkMeshes(backend);
      expect(drawnKinds(drawn)).toEqual({
        ...before.kinds,
        merged: 1,
        plainRows: 0,
        joinedGlass: 1,
        seeThroughRows: 0,
      });
      expect(drawnPartTriangles(drawn)).toEqual(before.triangles);
    },
  );

  it.each<ChunkTier>(["near", "mid"])(
    "has its merged mesh at %s write the outline ids its vertices carry before anything has been drawn with its material",
    (tier) => {
      const backend = restingBackend();
      backend.forceTier(tier);
      backend.setChunk(1, handedAndSeeThroughChunk());
      rest(backend);

      const outputs = mergedMeshes(backend).map((mesh) => materialOf(mesh).mrtNode);
      expect(outputs.map((output) => output?.has("id"))).toEqual([true]);
    },
  );

  it("asks for no frame until its rows have rested, and for none once they are merged", () => {
    const backend = restingBackend();
    backend.setChunk(1, handedAndSeeThroughChunk());
    drawUntilRest(backend);
    const waiting = backend.needsFrame();
    vi.advanceTimersByTime(WELL_PAST_REST_MS);
    const rested = backend.needsFrame();
    drawUntilRest(backend);

    expect({
      waiting,
      rested,
      after: backend.needsFrame(),
      merged: mergedMeshes(backend).length,
    }).toEqual({ waiting: false, rested: true, after: false, merged: 1 });
  });

  it.each<{ readonly how: string; readonly change: (backend: ThreeSceneBackend) => void }>([
    {
      how: "is edited",
      change: (backend) => backend.setChunk(1, handedChunk(HANDED_REBUILD_SHIFT_LDU)),
    },
    { how: "is drawn near", change: (backend) => backend.forceTier("near") },
    {
      how: "holds an item with a part still loading",
      change: (backend) => backend.expectMesh(1),
    },
    {
      how: "gets another mesh for one of its parts",
      change: (backend) => backend.setPartMeshes([{ index: 0, level: "far", part: part("a", 40) }]),
    },
  ])("draws row by row again as soon as it $how", ({ change }) => {
    const rested = restingBackend();
    rested.setChunk(1, handedAndSeeThroughChunk(HELD_ITEM));
    rest(rested);
    const merged = mergedMeshes(rested).length;
    change(rested);
    const neverRested = restingBackend();
    neverRested.setChunk(1, handedAndSeeThroughChunk(HELD_ITEM));
    neverRested.renderFrame(frameStats());
    change(neverRested);

    expect(merged).toBe(1);
    expect(chunkMeshes(rested).map(chunkRowText)).toEqual(
      chunkMeshes(neverRested).map(chunkRowText),
    );
  });

  it.each<{ readonly when: string; readonly merge: (backend: ThreeSceneBackend) => void }>([
    {
      when: "at mid, as soon as it is drawn far",
      merge: (backend) => {
        rest(backend);
        backend.forceTier("far");
      },
    },
    {
      when: "at far, once it has rested there",
      merge: (backend) => {
        backend.forceTier("far");
        rest(backend);
      },
    },
  ])("draws only its far rows' triangles as one mesh when it merged $when", ({ merge }) => {
    const backend = restingBackend();
    backend.setChunk(1, partlyVoxelizedChunk());
    merge(backend);
    const neverRested = restingBackend();
    neverRested.setChunk(1, partlyVoxelizedChunk());
    neverRested.renderFrame(frameStats());
    const atMid = drawnPartTriangles(chunkMeshes(neverRested));
    neverRested.forceTier("far");
    const rows = chunkMeshes(neverRested);

    const drawn = chunkMeshes(backend);
    expect(drawnPartTriangles(rows).length).toBeLessThan(atMid.length);
    expect(drawnPartTriangles(drawn)).toEqual(drawnPartTriangles(rows));
    expect(drawnKinds(drawn)).toEqual({ ...drawnKinds(rows), merged: 1, plainRows: 0 });
  });

  it("draws row by row on coming from far to mid when only its far rows are merged, then merges all its rows and disposes the far ones' mesh once", () => {
    const backend = restingBackend();
    backend.setChunk(1, partlyVoxelizedChunk());
    backend.renderFrame(frameStats());
    const rows = chunkMeshes(backend);
    const atMid = { kinds: drawnKinds(rows), triangles: drawnPartTriangles(rows) };
    backend.forceTier("far");
    rest(backend);
    const [farMesh] = mergedMeshes(backend);
    if (!farMesh) throw new Error("the far rows weren't merged");
    const disposed = vi.fn<() => void>();
    farMesh.geometry.addEventListener("dispose", disposed);

    backend.forceTier("mid");
    const returned = drawnKinds(chunkMeshes(backend));
    rest(backend);

    const drawn = chunkMeshes(backend);
    expect(returned).toEqual(atMid.kinds);
    expect(drawnKinds(drawn)).toEqual({ ...atMid.kinds, merged: 1, plainRows: 0 });
    expect(drawnPartTriangles(drawn)).toEqual(atMid.triangles);
    expect(disposed).toHaveBeenCalledOnce();
  });

  it("merges a few milliseconds a frame, drawing its rows until the whole mesh is ready", () => {
    const backend = restingBackend();
    backend.setChunk(1, handedAndSeeThroughChunk());
    backend.renderFrame(frameStats());
    const atRest = drawnPartTriangles(chunkMeshes(backend));
    const merged = mergedFrameByFrame(backend, MOST_MERGING_FRAMES);

    expect(merged.length).toBeGreaterThan(3);
    expect(merged.length).toBeLessThan(MOST_MERGING_FRAMES);
    expect(merged.slice(0, -1)).toEqual(merged.slice(1).map(() => 0));
    expect(merged.at(-1)).toBe(1);
    expect(drawnPartTriangles(chunkMeshes(backend))).toEqual(atRest);
  });

  it("merges its chunks while the view is still and asks for one frame once all are merged", () => {
    const backend = restingBackend();
    const nextFrame = framesAsked(backend);
    backend.setChunk(1, handedAndSeeThroughChunk());
    backend.setChunk(2, partlyVoxelizedChunk(HANDED_REBUILD_SHIFT_LDU));
    drawUntilRest(backend);
    nextFrame();
    vi.advanceTimersByTime(WELL_PAST_REST_MS);
    let now = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => ++now);
    const asked: boolean[] = [];
    const drawn: boolean[] = [];
    while (backend.needsFrame() && asked.length < MOST_MERGING_FRAMES) {
      const needed = backend.needsFrameAfterMerging();
      asked.push(needed);
      if (needed) drawn.push(...nextFrame().map(({ stillChanged }) => stillChanged));
    }
    clock.mockRestore();

    expect(asked.length).toBeGreaterThan(3);
    expect(asked.slice(0, -1)).toEqual(asked.slice(1).map(() => false));
    expect(asked.at(-1)).toBe(true);
    expect(drawn).toEqual([true]);
    expect(mergedMeshes(backend)).toHaveLength(2);
    expect(backend.needsFrame()).toBe(false);
  });

  it.each<{
    readonly how: string;
    readonly from: ChunkTier;
    readonly change: (backend: ThreeSceneBackend) => void;
  }>([
    {
      how: "is edited",
      from: "mid",
      change: (backend) => backend.setChunk(1, partlyVoxelizedChunk(HANDED_REBUILD_SHIFT_LDU)),
    },
    {
      how: "goes from mid to far",
      from: "mid",
      change: (backend) => backend.forceTier("far"),
    },
    {
      how: "comes from far to mid",
      from: "far",
      change: (backend) => backend.forceTier("mid"),
    },
    {
      how: "is drawn near and then at mid again",
      from: "mid",
      change: (backend) => {
        backend.forceTier("near");
        backend.forceTier("mid");
      },
    },
    {
      how: "goes from near to mid",
      from: "near",
      change: (backend) => backend.forceTier("mid"),
    },
    {
      how: "goes from mid to near",
      from: "mid",
      change: (backend) => backend.forceTier("near"),
    },
  ])("merges the rows it then draws when it $how halfway through merging", ({ from, change }) => {
    const backend = restingBackend();
    backend.forceTier(from);
    backend.setChunk(1, partlyVoxelizedChunk());
    const halfway = mergedFrameByFrame(backend, 2);
    change(backend);
    const rows = chunkMeshes(backend);
    const expected = { kinds: drawnKinds(rows), triangles: drawnPartTriangles(rows) };
    rest(backend);

    const drawn = chunkMeshes(backend);
    expect(halfway).toEqual([0, 0]);
    expect(expected.kinds.merged).toBe(0);
    expect(drawnKinds(drawn)).toEqual({
      ...expected.kinds,
      merged: 1,
      plainRows: 0,
      joinedGlass: 1,
      seeThroughRows: 0,
    });
    expect(drawnPartTriangles(drawn)).toEqual(expected.triangles);
  });

  it("keeps one merged mesh for near and one for mid, draws each again on returning, and disposes both once when the chunk is removed", () => {
    const backend = restingBackend();
    backend.setChunk(1, handedAndSeeThroughChunk());
    const restedAt = (tier: ChunkTier) => {
      backend.forceTier(tier);
      rest(backend);
      const [merged] = mergedMeshes(backend);
      if (!merged) throw new Error(`the chunk wasn't merged at ${tier}`);
      return merged;
    };
    const returnedTo = (tier: ChunkTier) => {
      backend.forceTier(tier);
      return mergedMeshes(backend);
    };
    const kept = [restedAt("mid"), restedAt("near")];
    const disposed = vi.fn<(which: number) => void>();
    kept.forEach(({ geometry }, i) => geometry.addEventListener("dispose", () => disposed(i)));
    const returned = [...returnedTo("mid"), ...returnedTo("near")];
    const disposedWhileAway = disposed.mock.calls.length;

    backend.deleteChunk(1);

    expect(kept[0]).not.toBe(kept[1]);
    expect(returned.map((mesh) => kept.indexOf(mesh))).toEqual([0, 1]);
    expect(disposedWhileAway).toBe(0);
    expect(disposed.mock.calls).toEqual([[0], [1]]);
    expect(mergedMeshes(backend)).toEqual([]);
  });

  it("has its merged mesh and its joined glass drawn once wherever they lie, so none of their vertices stay in memory, and then only in view", () => {
    const backend = restingBackend();
    backend.setChunk(1, { ...handedAndSeeThroughChunk(), originX: OUT_OF_SIGHT_LDU });
    const rowIds = chunkMeshes(backend).map(({ id }) => id);
    rest(backend);
    const [merged] = mergedMeshes(backend);
    const [glass] = joinedGlass(backend);
    if (!merged || !glass) throw new Error("the chunk wasn't merged");
    const scene: Scene = backend["scene"];
    const renderer = headlessWebGLRenderer();
    const drawFrom = (mesh: Mesh, camera: Camera, overrideMaterial: Material | null) => {
      const pipeline = new ChunkCullingPipeline(backend["drawnParts"]);
      const drawn = projected(pipeline, backend, camera);
      scene.overrideMaterial = overrideMaterial;
      if (drawn.includes(mesh.id)) {
        const { geometry, material } = mesh;
        if (Array.isArray(material)) throw new Error("the merged mesh draws with one material");
        const group = mesh.parent;
        if (!(group instanceof ChunkGroup)) throw new Error("the merged mesh isn't in a chunk");
        mesh.onAfterRender(renderer, scene, camera, geometry, material, group);
      }
      scene.overrideMaterial = null;
      return {
        drawn: drawn.includes(mesh.id),
        rows: drawn.filter((id) => rowIds.includes(id)).length,
        bytes: geometryBytes(mesh.geometry),
      };
    };
    const held = geometryBytes(merged.geometry);
    const glassIndex = glass.geometry.index?.array.byteLength ?? 0;

    expect(held).toBeGreaterThan(0);
    expect(geometryBytes(glass.geometry)).toBeGreaterThan(glassIndex);
    expect(drawFrom(merged, lowView(), new Material())).toEqual({
      drawn: true,
      rows: 0,
      bytes: held,
    });
    expect(drawFrom(merged, lowView(), null)).toEqual({ drawn: true, rows: 0, bytes: 0 });
    expect(drawFrom(glass, lowView(), null)).toEqual({ drawn: true, rows: 0, bytes: glassIndex });
    expect(drawFrom(merged, lowView(), null)).toEqual({ drawn: false, rows: 0, bytes: 0 });
    expect(drawFrom(glass, lowView(), null)).toEqual({ drawn: false, rows: 0, bytes: glassIndex });
    expect(drawFrom(merged, overheadAt(OUT_OF_SIGHT_LDU, 0), null)).toMatchObject({
      drawn: true,
      bytes: 0,
    });
  });

  it("isn't merged before the far studs have loaded, which rebuild every chunk", () => {
    const backend = restingBackendBeforeFarStuds([part("a", 20), printedPart("b", 30)]);
    backend.forceTier("near");
    backend.setChunk(1, handedAndSeeThroughChunk());
    rest(backend);
    const before = mergedMeshes(backend).length;

    backend.setFarStuds([stud()]);
    rest(backend);

    expect(before).toBe(0);
    expect(mergedMeshes(backend)).toHaveLength(1);
  });

  it("keeps merged meshes within their memory budget however many chunks rest, taking room for the chunks in view from those that have left mid", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    backend.forceTier(null);
    const everyPart = chunkWith(parts.map((_, i) => ({ part: i })));
    const mergedInView = (squareX: number) => {
      const x = squareX + (HEAVY_SQUARE_CHUNKS * CHUNK_LDU) / 2;
      showView(backend, x, HEAVY_SQUARE_VIEW_RISE, x - squareX, x, 0, x - squareX + 1);
      rest(backend);
      const chunks: Map<number, PlacedRecord> = backend["chunks"];
      const held = Array.from(chunks.values()).flatMap(({ group }) =>
        group.children.filter((child): child is Mesh => isMergedMesh(child)),
      );
      return {
        shown: mergedMeshes(backend).length,
        bytes: held.reduce((sum, { geometry }) => sum + geometryBytes(geometry), 0),
      };
    };
    for (let i = 0; i < HEAVY_SQUARE_CHUNKS ** 2; i++) {
      const originX = (i % HEAVY_SQUARE_CHUNKS) * CHUNK_LDU;
      const originZ = Math.floor(i / HEAVY_SQUARE_CHUNKS) * CHUNK_LDU;
      backend.setChunk(2 * i, { ...everyPart, originX, originZ });
      backend.setChunk(2 * i + 1, { ...everyPart, originX: originX + OUT_OF_SIGHT_LDU, originZ });
    }

    const first = mergedInView(0);
    const second = mergedInView(OUT_OF_SIGHT_LDU);

    expect(first.shown).toBeLessThan(HEAVY_SQUARE_CHUNKS ** 2);
    expect(first.bytes).toBeGreaterThan(MOST_MERGED_BYTES / 2);
    expect(first.bytes).toBeLessThanOrEqual(MOST_MERGED_BYTES);
    expect(second.shown).toBe(first.shown);
    expect(second.bytes).toBeLessThanOrEqual(MOST_MERGED_BYTES);
  });

  it("leaves the last quarter of the budget to small rows", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    const chunkOfRowsOf = (instances: number) =>
      chunkWith(parts.flatMap((_, i) => Array.from({ length: instances }, () => ({ part: i }))));
    const mergedBytesWith = (chunks: number, chunk: ChunkInstances, firstKey: number) => {
      for (let i = 0; i < chunks; i++) backend.setChunk(firstKey + i, chunk);
      rest(backend);
      return mergedMeshes(backend).reduce((sum, { geometry }) => sum + geometryBytes(geometry), 0);
    };

    const big = mergedBytesWith(6, chunkOfRowsOf(4), 0);
    const withSmall = mergedBytesWith(12, chunkOfRowsOf(1), 6);

    expect(big).toBeGreaterThan(MOST_MERGED_BYTES / 2);
    expect(big).toBeLessThanOrEqual(MOST_MERGED_BYTES * 0.75);
    expect(withSmall).toBeGreaterThan(MOST_MERGED_BYTES * 0.9);
    expect(withSmall).toBeLessThanOrEqual(MOST_MERGED_BYTES);
  });

  it.each<{ readonly when: string; readonly tiers: ReadonlyArray<ChunkTier> }>([
    { when: "once there is room for all of them", tiers: [] },
    { when: "after a look from near too", tiers: ["near", "mid"] },
  ])("merges the rows a chunk had to leave out $when", ({ tiers }) => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    const chunk = chunkWith(
      parts.flatMap((_, i) => (i < HEAVY_PARTS / 2 ? [{ part: i }, { part: i }] : [{ part: i }])),
    );
    const keys = Array.from({ length: HALF_FITTING_CHUNKS }, (_, key) => key);
    const drawnBy = (key: number) => {
      const kinds = drawnKinds(shownMeshes(placedRecord(backend, key).group));
      return { merged: kinds.merged, rows: kinds.plainRows };
    };
    for (const key of keys) backend.setChunk(key, chunk);
    rest(backend);
    const crowded = keys.map(drawnBy).filter(({ merged, rows }) => merged > 0 && rows > 0);
    const first = keys.slice(0, HALF_FITTING_CHUNKS / 2);
    const left = keys.slice(HALF_FITTING_CHUNKS / 2);

    for (const tier of tiers) {
      backend.forceTier(tier);
      rest(backend);
    }
    for (const key of first) backend.deleteChunk(key);
    rest(backend);

    expect(crowded.length).toBeGreaterThan(1);
    expect(left.map(drawnBy)).toEqual(left.map(() => ({ merged: 1, rows: 0 })));
  });

  it("goes on drawing the rows it could merge as one mesh until the mesh of all its rows is ready", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    const chunk = chunkWith(parts.flatMap((_, i) => [{ part: i }, { part: i }]));
    const keys = Array.from({ length: HALF_FITTING_CHUNKS }, (_, key) => key);
    const drawnBy = (key: number) => {
      const { merged, plainRows } = drawnKinds(shownMeshes(placedRecord(backend, key).group));
      return { merged, rows: plainRows };
    };
    for (const key of keys) backend.setChunk(key, chunk);
    rest(backend);
    const partial = keys.find((key) => drawnBy(key).merged > 0 && drawnBy(key).rows > 0);
    if (partial === undefined) throw new Error("no chunk had to leave rows out");
    const before = drawnBy(partial);

    for (const key of keys) if (key !== partial) backend.deleteChunk(key);
    drawUntilRest(backend);
    vi.advanceTimersByTime(WELL_PAST_REST_MS);
    const frames = frameByFrame(backend, () => drawnBy(partial));

    const waited = frames.filter(({ rows }) => rows > 0);
    expect(waited.length).toBeGreaterThan(1);
    expect(waited).toEqual(waited.map(() => before));
    expect(drawnBy(partial)).toEqual({ merged: 1, rows: 0 });
  });

  it("keeps the other chunks' merged meshes when the view moves while a partial mesh is being replaced near the memory limit", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    const chunk = chunkWith(parts.map((_, i) => ({ part: i })));
    const keys = Array.from({ length: HEAVY_ROW_CHUNKS }, (_, key) => key);
    const drawnBy = (key: number) => {
      const { merged, plainRows } = drawnKinds(shownMeshes(placedRecord(backend, key).group));
      return { merged, rows: plainRows };
    };
    for (const key of keys) backend.setChunk(key, chunk);
    rest(backend);
    const partial = keys.find((key) => drawnBy(key).merged === 1 && drawnBy(key).rows > 0) ?? 0;
    const kept = keys.slice(0, partial);
    const freed = HEAVY_ROW_CHUNKS;
    for (const key of keys.slice(partial)) backend.deleteChunk(key);
    backend.setChunk(
      freed,
      chunkWith(parts.slice(0, HEAVY_PARTS / 2).map((_, i) => ({ part: i }))),
    );
    backend.setChunk(
      partial,
      chunkWith(parts.slice(0, (3 * HEAVY_PARTS) / 4).map((_, i) => ({ part: i }))),
    );
    rest(backend);
    const missing = drawnBy(partial).rows;
    backend.deleteChunk(freed);
    drawUntilRest(backend);
    vi.advanceTimersByTime(WELL_PAST_REST_MS);
    let now = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 0.1));
    backend.renderFrame(frameStats());
    const merging = backend["chunkMerging"];
    const replacing = merging.bytes > MOST_MERGED_BYTES;

    showView(backend, 1, MID_EYE_HEIGHT_LDU, 1, 0, 0, 0);
    const afterMove = kept.map(drawnBy);
    clock.mockRestore();
    vi.advanceTimersByTime(WELL_PAST_REST_MS);
    drawUntilRest(backend);

    expect(missing).toBeGreaterThan(0);
    expect(drawnBy(partial)).toEqual({ merged: 1, rows: 0 });
    expect(replacing).toBe(true);
    expect(afterMove).toEqual(kept.map(() => ({ merged: 1, rows: 0 })));
    expect(merging.bytes).toBeLessThanOrEqual(MOST_MERGED_BYTES);
  });

  it("draws its whole mid mesh at once on returning from near, where it had to leave rows out", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    backend.setPartMeshes(
      parts.map((_, index) => ({ index, level: "far", part: part(`light ${index}`, 20) })),
    );
    const chunk = chunkWith(parts.flatMap((_, i) => [{ part: i }, { part: i }]));
    const keys = Array.from({ length: HALF_FITTING_CHUNKS }, (_, key) => key);
    const drawn = () =>
      keys.map((key) => {
        const kinds = drawnKinds(shownMeshes(placedRecord(backend, key).group));
        return { merged: kinds.merged, rows: kinds.plainRows };
      });
    for (const key of keys) backend.setChunk(key, chunk);
    rest(backend);
    backend.forceTier("near");
    rest(backend);
    const near = drawn();

    backend.forceTier("mid");
    backend.renderFrame(frameStats());

    expect(near.filter(({ merged, rows }) => merged > 0 && rows > 0)).not.toEqual([]);
    expect(drawn()).toEqual(keys.map(() => ({ merged: 1, rows: 0 })));
  });

  it("keeps a hidden merged mesh when dropping it wouldn't make room for a big row", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    backend.forceTier(null);
    const smallRows = chunkWith(parts.map((_, i) => ({ part: i })));
    const bigRows = chunkWith([0, 0, 1, 1].map((shape) => ({ part: shape })));
    const lookFrom = (x: number, y: number) => {
      showView(backend, x, y, 1, x, 0, 0);
      rest(backend);
    };
    const kept = () => {
      const { group, tier } = placedRecord(backend, 0);
      return { tier, held: group.children.filter(isMergedMesh) };
    };
    backend.setChunk(0, smallRows);
    for (let key = 1; key <= SMALL_ROW_CHUNKS_PAST_BIG_SHARE; key++) {
      backend.setChunk(key, { ...smallRows, originX: HEAVY_NEIGHBOUR_LDU });
    }
    lookFrom(HEAVY_NEIGHBOUR_LDU / 2, HEAVY_NEIGHBOUR_LDU / 2);
    const atMid = kept();
    lookFrom(0, CLOSE_TO_HEAVY_CHUNK_LDU);
    const near = kept();

    backend.setChunk(SMALL_ROW_CHUNKS_PAST_BIG_SHARE + 1, {
      ...bigRows,
      originX: HEAVY_NEIGHBOUR_LDU,
    });
    rest(backend);

    expect(near.tier).not.toBe(atMid.tier);
    expect(atMid.held).toHaveLength(1);
    expect(kept()).toEqual(near);
    expect(near.held).toEqual(expect.arrayContaining(atMid.held));
    const added = placedRecord(backend, SMALL_ROW_CHUNKS_PAST_BIG_SHARE + 1).group;
    expect(added.children.filter(isMergedMesh)).toEqual([]);
  });

  it("merges a chunk that found no room once chunks that had it leave mid", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    backend.forceTier(null);
    const everyPart = chunkWith(parts.map((_, i) => ({ part: i })));
    const last = HEAVY_ROW_CHUNKS - 1;
    const lookedAtFrom = (x: number) => {
      showView(backend, x, HEAVY_SQUARE_VIEW_RISE, 1, x, 0, 0);
      rest(backend);
      const { group, tier } = placedRecord(backend, last);
      return { tier, merged: shownMeshes(group).some(isMergedMesh) };
    };
    for (let i = 0; i <= last; i++) {
      backend.setChunk(i, { ...everyPart, originX: i * HEAVY_ROW_CHUNKS_APART_LDU });
    }

    const crowded = lookedAtFrom(0);
    const roomier = lookedAtFrom(HEAVY_ROW_LEAVES_MID_LDU);

    expect(crowded.merged).toBe(false);
    expect(roomier).toEqual({ tier: crowded.tier, merged: true });
  });
});

const EYE_HEIGHT_LDU_AT = {
  near: NEAR_EYE_HEIGHT_LDU,
  mid: MID_EYE_HEIGHT_LDU,
  far: FAR_TIER_EYE_HEIGHT_LDU,
};
const TIERS_BY_NUMBER: ReadonlyArray<ChunkTier> = ["near", "mid", "far"];
const LONGEST_WAIT_FOR_OTHERS_MS = 100;
const QUICK_INSTANCE_MS = 0.25;
const MANY_CHUNKS = 24;

function lookFromTier(backend: ThreeSceneBackend, tier: ChunkTier): void {
  showView(backend, 320, EYE_HEIGHT_LDU_AT[tier], 321, 320, 0, 320);
}

function restedInView(
  tier: ChunkTier,
  chunks: ReadonlyArray<ChunkInstances> = [partlyVoxelizedChunk()],
): ThreeSceneBackend {
  const backend = restingBackend();
  backend.forceTier(null);
  chunks.forEach((chunk, i) => backend.setChunk(i + 1, chunk));
  lookFromTier(backend, tier);
  rest(backend);
  drawUntilRest(backend);
  return backend;
}

function drawnAs(backend: ThreeSceneBackend, key = 1) {
  const { group, tier } = placedRecord(backend, key);
  const { merged, plainRows } = drawnKinds(shownMeshes(group));
  return { tier: TIERS_BY_NUMBER[tier], merged, plainRows };
}

function frameByFrame<Seen>(
  backend: ThreeSceneBackend,
  see: (at: number) => Seen,
  msPerInstance = 1,
): Seen[] {
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += msPerInstance));
  const seen: Seen[] = [];
  while (backend.needsFrame() && seen.length < MOST_MERGING_FRAMES) {
    backend.renderFrame(frameStats());
    seen.push(see(now));
  }
  clock.mockRestore();
  return seen;
}

function trianglesInView(tier: ChunkTier, chunk: ChunkInstances): string[] {
  const backend = restingBackend();
  backend.setChunk(1, chunk);
  backend.forceTier(tier);
  return drawnPartTriangles(chunkMeshes(backend));
}

describe("a rested chunk that the view brings to another detail level", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<{ readonly from: ChunkTier; readonly to: ChunkTier }>([
    { from: "mid", to: "near" },
    { from: "near", to: "mid" },
    { from: "near", to: "far" },
    { from: "far", to: "mid" },
  ])(
    "goes on drawing its merged rows at $from until those for $to are ready, and never draws row by row",
    ({ from, to }) => {
      const backend = restedInView(from);
      const before = drawnAs(backend);

      lookFromTier(backend, to);
      const frames = frameByFrame(backend, () => drawnAs(backend));

      const waited = frames.filter(({ tier }) => tier === from);
      expect(before).toEqual({ tier: from, merged: 1, plainRows: 0 });
      expect(waited.length).toBeGreaterThan(2);
      expect(frames).toEqual([
        ...waited.map(() => before),
        ...frames.slice(waited.length).map(() => ({ tier: to, merged: 1, plainRows: 0 })),
      ]);
      expect(drawnAs(backend).tier).toBe(to);
      expect(drawnPartTriangles(chunkMeshes(backend))).toEqual(
        trianglesInView(to, partlyVoxelizedChunk()),
      );
    },
  );

  it("passes through mid on its way from far to near, which is ready sooner, and always draws merged rows", () => {
    const backend = restedInView("far");

    lookFromTier(backend, "near");
    const frames = frameByFrame(backend, () => drawnAs(backend));

    expect(frames.map(({ tier }) => tier).filter((tier, i, all) => tier !== all[i - 1])).toEqual([
      "far",
      "mid",
      "near",
    ]);
    expect(frames.filter(({ plainRows }) => plainRows > 0)).toEqual([]);
  });

  it("shows the chunks that are ready while the still view merges the others without drawing between steps", () => {
    const chunks = Array.from({ length: MANY_CHUNKS }, () => partlyVoxelizedChunk());
    const backend = restedInView("mid", chunks);
    let now = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += QUICK_INSTANCE_MS));
    lookFromTier(backend, "near");
    const nearDrawn: number[] = [];
    for (let step = 0; backend.needsFrame() && step < MOST_MERGING_FRAMES; step++) {
      if (!backend.needsFrameAfterMerging()) continue;
      backend.renderFrame(frameStats());
      nearDrawn.push(chunks.filter((_, i) => drawnAs(backend, i + 1).tier === "near").length);
    }
    clock.mockRestore();

    const first = nearDrawn.find((near) => near > 0);
    expect(first).toBeLessThan(MANY_CHUNKS);
    expect(nearDrawn.at(-1)).toBe(MANY_CHUNKS);
    expect(backend.needsFrame()).toBe(false);
  });

  it("changes level in the same frame as the chunks beside it", () => {
    const beside = partlyVoxelizedChunk(CHUNK_LDU / 8);
    const backend = restedInView("mid", [partlyVoxelizedChunk(), beside, beside]);

    lookFromTier(backend, "near");
    const tiers = frameByFrame(
      backend,
      () => [1, 2, 3].map((key) => drawnAs(backend, key).tier).join(" "),
      QUICK_INSTANCE_MS,
    );

    expect(new Set(tiers)).toEqual(new Set(["mid mid mid", "near near near"]));
  });

  it("merges every row at the next level, within the memory budget, when the budget holds one level of the chunks in view but not two", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    const chunk = chunkWith(parts.flatMap((_, i) => [{ part: i }, { part: i }]));
    const keys = Array.from({ length: HALF_FITTING_CHUNKS / 2 }, (_, key) => key);
    const shown = () => keys.map((key) => drawnAs(backend, key));
    const heldBytes = () =>
      keys
        .flatMap((key) => placedRecord(backend, key).group.children)
        .filter((child): child is Mesh => isMergedMesh(child))
        .reduce((sum, { geometry }) => sum + geometryBytes(geometry), 0);
    backend.forceTier(null);
    for (const key of keys) backend.setChunk(key, chunk);
    lookFromTier(backend, "mid");
    rest(backend);
    const before = { shown: shown(), bytes: heldBytes() };

    lookFromTier(backend, "near");
    drawUntilRest(backend);

    expect(before.shown).toEqual(keys.map(() => ({ tier: "mid", merged: 1, plainRows: 0 })));
    expect(before.bytes).toBeGreaterThan(MOST_MERGED_BYTES / 2);
    expect(shown()).toEqual(keys.map(() => ({ tier: "near", merged: 1, plainRows: 0 })));
    expect(heldBytes()).toBeLessThanOrEqual(MOST_MERGED_BYTES);
  });

  it("waits no more than a tenth of a second for the chunks beside it", () => {
    const chunks = Array.from({ length: MANY_CHUNKS }, () => partlyVoxelizedChunk());
    const backend = restedInView("mid", chunks);
    const keys = chunks.map((_, i) => i + 1);

    lookFromTier(backend, "near");
    const frames = frameByFrame(
      backend,
      (at) => ({
        at,
        near: keys.filter((key) => drawnAs(backend, key).tier === "near").length,
      }),
      QUICK_INSTANCE_MS,
    );

    const [first] = frames;
    const switched = frames.find(({ near }) => near > 0);
    if (!first || !switched) throw new Error("no chunk was drawn near");
    expect(switched.near).toBeLessThan(MANY_CHUNKS);
    expect(switched.at - first.at).toBeGreaterThan(LONGEST_WAIT_FOR_OTHERS_MS);
    expect(switched.at - first.at).toBeLessThan(LONGEST_WAIT_FOR_OTHERS_MS * 1.5);
    expect(keys.map((key) => drawnAs(backend, key))).toEqual(
      keys.map(() => ({ tier: "near", merged: 1, plainRows: 0 })),
    );
  });

  it("redraws the shadow map once, after the last chunk has changed level", () => {
    const chunks = Array.from({ length: MANY_CHUNKS }, () => partlyVoxelizedChunk());
    const backend = restedInView("mid", chunks);
    backend["light"](stubRenderer(), SHADOWS_ONLY, HARDWARE);
    const { shadow } = backend["sun"];
    drawUntilRest(backend);
    shadow.needsUpdate = false;

    lookFromTier(backend, "near");
    const redraws = frameByFrame(
      backend,
      () => {
        const redrawn = shadow.needsUpdate;
        shadow.needsUpdate = false;
        return redrawn
          ? chunks.filter((_, i) => drawnAs(backend, i + 1).tier === "near").length
          : null;
      },
      QUICK_INSTANCE_MS,
    ).filter((near) => near !== null);

    expect(redraws).toEqual([MANY_CHUNKS]);
  });

  it("keeps the merged mesh it draws, and comes to rest, when the view turns back before the change", () => {
    const backend = restedInView("mid");
    const before = mergedMeshes(backend);

    lookFromTier(backend, "near");
    backend.renderFrame(frameStats());
    lookFromTier(backend, "mid");
    const after = frameByFrame(backend, () => mergedMeshes(backend));

    expect(before).toHaveLength(1);
    expect(after.every(([mesh]) => mesh === before[0])).toBe(true);
    expect(mergedMeshes(backend)).toEqual(before);
    expect(drawnAs(backend).tier).toBe("mid");
    expect(backend.needsFrame()).toBe(false);
  });

  it("draws at the level the view asks for as soon as an edit replaces its rows", () => {
    const backend = restedInView("mid");
    const edited = partlyVoxelizedChunk(HANDED_REBUILD_SHIFT_LDU);

    lookFromTier(backend, "near");
    backend.renderFrame(frameStats());
    backend.setChunk(1, edited);
    backend.renderFrame(frameStats());

    expect(drawnAs(backend).tier).toBe("near");
    expect(drawnPartTriangles(chunkMeshes(backend))).toEqual(trianglesInView("near", edited));
  });

  it("goes on drawing its merged rows while it takes up a mesh that arrived for the level it goes to", () => {
    const chunk = chunkWith([{ part: 0 }, { part: 1 }]);
    const backend = restedInView("mid", [chunk]);
    for (const index of [0, 1]) {
      backend.setPartMeshes([{ index, level: "far", part: part(`block ${index}`, 10) }]);
    }
    rest(backend);
    const arrived = part("a", 40);
    backend.setPartMeshes([{ index: 0, level: "detailed", part: arrived }]);

    lookFromTier(backend, "near");
    const frames = frameByFrame(backend, () => drawnAs(backend));

    const fresh = restingBackend([arrived, printedPart("b", 30)]);
    fresh.setChunk(1, chunk);
    fresh.forceTier("near");
    expect(frames.filter(({ merged, plainRows }) => merged !== 1 || plainRows > 0)).toEqual([]);
    expect(new Set(frames.map(({ tier }) => tier))).toEqual(new Set(["mid", "near"]));
    expect(drawnPartTriangles(chunkMeshes(backend))).toEqual(
      drawnPartTriangles(chunkMeshes(fresh)),
    );
  });
});

const VEHICLE = 1;
const PLAN_VIEW_HALF_HEIGHT_LDU = 1_000;
const PLAN_VEHICLE_RENDER_ORDER = 1.55;

function vehicleBody(backend: ThreeSceneBackend, vehicle = VEHICLE): Object3D {
  const vehicles: Map<number, { body: { group: Object3D } }> = backend["vehicles"];
  const record = vehicles.get(vehicle);
  if (!record) throw new Error(`vehicle ${vehicle} is not placed`);
  return record.body.group;
}

function vehicleMeshes(backend: ThreeSceneBackend, vehicle = VEHICLE): Mesh[] {
  return shownMeshes(vehicleBody(backend, vehicle));
}

function mergedVehicleMesh(backend: ThreeSceneBackend): Mesh {
  const [merged, ...others] = vehicleMeshes(backend).filter(isMergedMesh);
  if (!merged || others.length > 0) throw new Error("the vehicle isn't drawn as one merged mesh");
  return merged;
}

function showPlan(backend: ThreeSceneBackend): void {
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 0, 0, 0, 0, PLAN_VIEW_HALF_HEIGHT_LDU);
}

function shadowsBackIn3d(builtIn: "plan" | "3d"): string[] {
  const backend = restingBackend();
  if (builtIn === "plan") showPlan(backend);
  backend.renderFrame(frameStats());
  backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
  const rows = vehicleMeshes(backend);
  rest(backend);
  showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 1, 0, 0, 0);
  backend.renderFrame(frameStats());
  return [...rows, mergedVehicleMesh(backend)].map(
    ({ castShadow, receiveShadow }) => `${String(castShadow)}/${String(receiveShadow)}`,
  );
}

describe("a vehicle whose rows have rested", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws its plain parts and their fixed-colour faces as one mesh with the same triangles, facing, colours and outline ids, its see-through parts and faces as another, and its studs in their own rows", () => {
    const backend = restingBackend();
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
    const rows = vehicleMeshes(backend);
    const before = { kinds: drawnKinds(rows), triangles: drawnPartTriangles(rows) };

    rest(backend);

    const drawn = vehicleMeshes(backend);
    expect(before.kinds.plainRows).toBeGreaterThan(1);
    expect(before.kinds.seeThroughRows).toBeGreaterThan(1);
    expect(drawnKinds(drawn)).toEqual({
      ...before.kinds,
      merged: 1,
      plainRows: 0,
      joinedGlass: 1,
      seeThroughRows: 0,
    });
    expect(drawnPartTriangles(drawn)).toEqual(before.triangles);
  });

  it("stays merged and moves with its pose while it runs, casting and catching shadows like its rows", () => {
    const backend = restingBackend();
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
    const [row] = vehicleMeshes(backend);
    if (!row) throw new Error("the vehicle has no rows");
    rest(backend);
    const merged = mergedVehicleMesh(backend);

    const followed = [100, 220].map((x) => {
      backend.setVehiclePose(VEHICLE, x, 8, 0, x / 100, 0.1, 0.05);
      rest(backend);
      backend["scene"].updateMatrixWorld();
      return {
        merged: mergedVehicleMesh(backend) === merged,
        x: new Vector3().setFromMatrixPosition(merged.matrixWorld).x + backend["renderOriginX"],
        turnedLikeItsRows: merged.matrixWorld.equals(row.matrixWorld),
      };
    });

    expect({ followed, casts: merged.castShadow, catches: merged.receiveShadow }).toEqual({
      followed: [100, 220].map((x) => ({ merged: true, x, turnedLikeItsRows: true })),
      casts: row.castShadow,
      catches: row.receiveShadow,
    });
  });

  it("merges in the plan as well, over the plan's own layers, while chunks wait for the 3D view", () => {
    const backend = restingBackend();
    showPlan(backend);
    backend.setChunk(1, handedAndSeeThroughChunk());
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());

    rest(backend);

    const merged = mergedVehicleMesh(backend);
    const inPlan = { order: merged.renderOrder, asksForAnother: backend.needsFrame() };
    showView(backend, 0, VIEW_EYE_HEIGHT_LDU, 1, 0, 0, 0);
    backend.renderFrame(frameStats());
    expect({
      inPlan,
      backIn3d: { order: merged.renderOrder, casts: merged.castShadow },
      sameMesh: mergedVehicleMesh(backend) === merged,
    }).toEqual({
      inPlan: { order: PLAN_VEHICLE_RENDER_ORDER, asksForAnother: false },
      backIn3d: { order: 0, casts: true },
      sameMesh: true,
    });
  });

  it("draws its see-through parts over the rest of it in the plan, whichever row is higher", () => {
    const backend = restingBackend();
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
    const ordersInPlan = () => {
      const orders = { solid: new Set<number>(), seeThrough: new Set<number>() };
      for (const mesh of vehicleMeshes(backend)) {
        const seesThrough = materialOf(mesh).opacity < 1;
        (seesThrough ? orders.seeThrough : orders.solid).add(mesh.renderOrder);
      }
      return { solid: [...orders.solid], seeThrough: [...orders.seeThrough] };
    };
    showPlan(backend);
    backend.renderFrame(frameStats());
    const asRows = ordersInPlan();
    rest(backend);
    const merged = ordersInPlan();

    expect(mergedVehicleMesh(backend).visible).toBe(true);
    expect(asRows.solid).toEqual([PLAN_VEHICLE_RENDER_ORDER]);
    expect(Math.min(...asRows.seeThrough)).toBeGreaterThan(PLAN_VEHICLE_RENDER_ORDER);
    expect(merged).toEqual(asRows);
  });

  it("keeps one merged mesh for near and one for further away, draws each again on returning, and disposes both once when it is removed", () => {
    const backend = restingBackend();
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
    const restedAt = (tier: ChunkTier) => {
      backend.forceTier(tier);
      rest(backend);
      return mergedVehicleMesh(backend);
    };
    const kept = [restedAt("near"), restedAt("mid")];
    const disposed = vi.fn<(which: number) => void>();
    kept.forEach(({ geometry }, i) => geometry.addEventListener("dispose", () => disposed(i)));
    const returned = (["near", "far", "near", "mid"] as const).map((tier) => {
      backend.forceTier(tier);
      return kept.indexOf(mergedVehicleMesh(backend));
    });
    const disposedWhileAway = disposed.mock.calls.length;

    backend.deleteVehicle(VEHICLE);

    expect(kept[0]).not.toBe(kept[1]);
    expect(returned).toEqual([0, 1, 0, 1]);
    expect(disposedWhileAway).toBe(0);
    expect(disposed.mock.calls).toEqual([[0], [1]]);
  });

  it("takes its level from the plan's scale in the plan, and keeps its see-through parts over the rest of it at each", () => {
    const backend = restingBackend();
    backend.forceTier(null);
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
    const drawnAt = (halfHeightLdu: number) => {
      showView(backend, 0, FAR_EYE_HEIGHT_LDU, 0, 0, 0, 0, halfHeightLdu);
      const rows = vehicleMeshes(backend);
      rest(backend);
      const merged = mergedVehicleMesh(backend);
      const seeThrough = rows.filter((mesh) => materialOf(mesh).opacity < 1);
      return {
        level: vehicleRecord(backend).tier,
        solidOrders: new Set(
          [merged, ...rows.filter((mesh) => !seeThrough.includes(mesh))].map(
            ({ renderOrder }) => renderOrder,
          ),
        ),
        glassAbove: seeThrough.every(({ renderOrder }) => renderOrder > merged.renderOrder),
        seeThrough: seeThrough.length,
      };
    };

    const close = drawnAt(CLOSE_PLAN_HALF_HEIGHT_LDU);
    const wide = drawnAt(4 * PLAN_VIEW_HALF_HEIGHT_LDU);

    expect(close.level).toBeLessThan(wide.level);
    for (const { solidOrders, glassAbove, seeThrough } of [close, wide]) {
      expect([...solidOrders]).toEqual([PLAN_VEHICLE_RENDER_ORDER]);
      expect(glassAbove).toBe(true);
      expect(seeThrough).toBeGreaterThan(0);
    }
  });

  it("draws row by row again as soon as it gets another model, and disposes its merged mesh once", () => {
    const backend = restingBackend();
    backend.setVehicle(VEHICLE, handedAndSeeThroughChunk());
    rest(backend);
    const disposed = vi.fn<() => void>();
    mergedVehicleMesh(backend).geometry.addEventListener("dispose", disposed);

    backend.setVehicle(VEHICLE, handedChunk());
    const replaced = drawnKinds(vehicleMeshes(backend));
    const disposedOnReplace = disposed.mock.calls.length;
    backend.deleteVehicle(VEHICLE);

    expect({
      merged: replaced.merged,
      hasRows: replaced.plainRows > 0,
      disposedOnReplace,
      disposed: disposed.mock.calls.length,
    }).toEqual({ merged: 0, hasRows: true, disposedOnReplace: 1, disposed: 1 });
  });

  it("casts and catches shadows in 3D with all its parts, whichever view it was built and merged in", () => {
    const built3d = shadowsBackIn3d("3d");

    expect(built3d).toContain("true/true");
    expect(shadowsBackIn3d("plan")).toEqual(built3d);
  });

  it("keeps vehicles' merged meshes within a budget of their own, and merges a vehicle left out as soon as another one goes", () => {
    const parts = Array.from({ length: HEAVY_PARTS }, (_, i) => heavyPart(`heavy ${i}`));
    const backend = restingBackend(parts);
    const everyPart = chunkWith(parts.map((_, i) => ({ part: i })));
    const vehicles = Array.from({ length: HEAVY_VEHICLES }, (_, i) => i + 1);
    for (const vehicle of vehicles) backend.setVehicle(vehicle, everyPart);
    const mergedAtRest = (placed: ReadonlyArray<number>) => {
      rest(backend);
      const merged = placed.flatMap((vehicle) =>
        vehicleMeshes(backend, vehicle).filter(isMergedMesh),
      );
      return {
        vehicles: merged.length,
        bytes: merged.reduce((sum, { geometry }) => sum + geometryBytes(geometry), 0),
      };
    };

    const crowded = mergedAtRest(vehicles);
    const [first, ...others] = vehicles;
    if (first === undefined) throw new Error("no vehicle is placed");
    const missing = HEAVY_VEHICLES - crowded.vehicles;
    for (const vehicle of others.slice(0, missing)) backend.deleteVehicle(vehicle);
    const roomier = mergedAtRest([first, ...others.slice(missing)]);
    backend.setChunk(1, everyPart);
    rest(backend);

    expect(missing).toBeGreaterThan(0);
    expect(crowded.bytes).toBeGreaterThan(MOST_MERGED_VEHICLE_BYTES / 2);
    expect(crowded.bytes).toBeLessThanOrEqual(MOST_MERGED_VEHICLE_BYTES);
    expect(roomier.vehicles).toBe(crowded.vehicles);
    expect(roomier.bytes).toBeLessThanOrEqual(MOST_MERGED_VEHICLE_BYTES);
    expect(mergedMeshes(backend)).toHaveLength(1);
  });
});

it("keeps a parked vehicle pitched and rolled on its grade when its part meshes arrive later", () => {
  const { backend } = tieredBackend();
  backend.setVehicle(0, MIXED);
  backend.setVehiclePose(0, 10, 20, 30, 0.5, 0.1, 0.05);
  const stands = () => backend["vehicles"].get(0)?.group.rotation.toArray();
  const parked = stands();

  backend.setPartMeshes([{ index: 1, level: "detailed", part: part("b", 40) }]);

  expect(parked).toEqual([0.05, -0.5, 0.1, "YZX"]);
  expect(stands()).toEqual(parked);
});
