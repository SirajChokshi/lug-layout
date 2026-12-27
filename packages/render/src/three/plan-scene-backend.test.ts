import { plasticColors } from "../palette-colors.test-support.ts";
import { INHERIT_COLOR, type PartAsset, type StudPrimitiveAsset } from "@brr/catalog";
import { CHUNK_LDU, chunkKey } from "@brr/math";
import type { PlanGlyph } from "@brr/schema/bundle";
import {
  AlwaysDepth,
  Color,
  InstancedMesh,
  LineBasicNodeMaterial,
  LineSegments,
  Mesh,
  SRGBColorSpace,
  Sphere,
  Vector3,
  type BufferGeometry,
  type InstancedBufferGeometry,
  type Object3D,
  type WebGPURenderer,
} from "three/webgpu";
import { describe, expect, it } from "vitest";
import {
  PLAN_POSE_FLOATS,
  type PlanInstances,
  type PlanPartLines,
  type PlanSprite,
} from "../plan-scene.ts";
import { GROUND_CENTRELINE_SRGB, trackLevelTone, trackRampFootTone } from "../plan-track-levels.ts";
import type { ChunkInstances, PartPalette, WorldBox } from "../scene-backend.ts";
import {
  GHOST_PART_PLAIN,
  STUD_OF_UNOWNED_PART,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  writePerspectiveView,
} from "../scene-backend.ts";
import { StudMesh } from "./stud-mesh.ts";
import {
  DisposeWatch,
  drawState,
  renderablesUnder,
  type Renderable,
} from "./dispose-watch.test-support.ts";
import { drawOrder } from "./draw-order.test-support.ts";
import {
  PLAN_LDU_PER_PX,
  PLAN_REACH,
  PLAN_SCALE_FLOATS,
  PLAN_STUD_PITCH_PX,
} from "./plan-scale.ts";
import { part } from "./part-asset.test-support.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const RED = 4;
const BLUE = 1;
const CLEAR_BLUE = 43;
const RED_SRGB = 0xc91a09;
const BLUE_SRGB = 0x0055bf;
const CLEAR_BLUE_SRGB = 0xaefeff;
const CLEAR_ALPHA = 128;
const SAMPLES = 16;
const ZOOMED_IN_PX = 40;
const STUD_TOP_LDU = 4;
const STUD_RADIUS_LDU = 6;
const UPRIGHT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
function raisedTo(y: number): ReadonlyArray<number> {
  return [...UPRIGHT.slice(0, 7), y, ...UPRIGHT.slice(8)];
}

const ON_ITS_SIDE = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
const BATCH_LDU = 8 * CHUNK_LDU;
const FAR_AREA_LDU = 4 * BATCH_LDU;
const TRANSLATION_X = 3;
const OVERHANG_LDU = 300;
const WIDE_VIEW_WIDTH_PX = 1_600;
const WIDE_VIEW_HEIGHT_PX = 400;
const STUDS_SHOW_HALF_HEIGHT_LDU = 600;
const WIDE_VIEW_HALF_WIDTH_LDU =
  STUDS_SHOW_HALF_HEIGHT_LDU * (WIDE_VIEW_WIDTH_PX / WIDE_VIEW_HEIGHT_PX);
const ROUNDING_LDU = 0.01;
const REBUILDS = 5;
const RED_PALETTE_INDEX = 0;
const BLUE_PALETTE_INDEX = 1;
const TURN_22_5_DEGREES = Math.PI / 8;
const TRACK_TOP_LDU = 8;
const LOW_DECK_LDU = 16;
const HIGH_DECK_LDU = 64;
const DECK_MID_LDU = 4;
const DECK_TOP_LDU = 8;
const RAIL_TOP_LDU = 24;
const SLEEPER_TOP_LDU = 8;
const STUD_HEIGHT_LDU = 4;
const DECK_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0, 5],
  [0, -5],
  [20, -5],
  [0, 5],
  [20, -5],
  [20, 5],
];

function placedAt(yLdu: number, zLdu: number): ReadonlyArray<number> {
  return [1, 0, 0, 0, 0, 1, 0, yLdu, 0, 0, 1, zLdu];
}

function raisedTestLines(): PlanPartLines {
  return {
    topY: DECK_TOP_LDU,
    bottomY: 0,
    outline: new Float32Array(0),
    centre: Float32Array.of(0, 0, 20, 0),
    deck: Float32Array.from(DECK_POINTS.flat()),
    deckEdges: Float32Array.of(0, 5, 20, 5, 20, -5, 0, -5),
  };
}

function float32(values: ReadonlyArray<number>): number[] {
  return Array.from(Float32Array.from(values));
}

function toneColors(rank: number, count: number) {
  const tone = trackLevelTone(rank, count);
  return {
    fill: float32(new Color(tone.fillSrgb).toArray()),
    ink: float32(new Color(tone.inkSrgb).toArray()),
  };
}

function planScale(studPitchPx: number, lduPerPx: number): Float64Array {
  const scale = new Float64Array(PLAN_SCALE_FLOATS);
  scale[PLAN_STUD_PITCH_PX] = studPitchPx;
  scale[PLAN_LDU_PER_PX] = lduPerPx;
  scale[PLAN_REACH] = Number.POSITIVE_INFINITY;
  return scale;
}

interface PixelExtras {
  readonly blend?: number;
  readonly share?: number;
  readonly drop?: number;
}

type GlyphPixel = readonly [covered: number, index: number, extras?: PixelExtras];

function glyph(
  colors: ReadonlyArray<number>,
  pixels: ReadonlyArray<GlyphPixel>,
  topLdu = 0,
): PlanGlyph {
  return {
    pixelsPerStud: 8,
    samplesPerPixelSide: 4,
    originX: -1,
    originZ: 0,
    width: pixels.length,
    depth: 1,
    topLdu,
    colors: Uint32Array.from(colors),
    coverage: Uint8Array.from(pixels, ([covered]) => covered),
    colorIndex: Uint16Array.from(pixels, ([, index]) => index),
    blendIndex: Uint16Array.from(pixels, ([, , extras]) => extras?.blend ?? 0),
    blendShare: Uint8Array.from(pixels, ([, , extras]) => extras?.share ?? 0),
    drops: Uint16Array.from(pixels, ([, , extras]) => extras?.drop ?? 0),
    loopStarts: new Uint32Array(1),
    vertices: new Uint16Array(0),
  };
}

function studPrimitive(): StudPrimitiveAsset {
  return {
    mesh: {
      positions: Float32Array.of(STUD_RADIUS_LDU, 0, 0, 0, STUD_TOP_LDU, STUD_RADIUS_LDU, 0, 0, 0),
      normals: new Float32Array(9),
      indices: Uint32Array.of(0, 1, 2),
    },
  };
}

function carriagePart(): PartAsset {
  return {
    ...trackPart(),
    id: "carriage",
    title: "carriage",
    role: "detail",
    mesh: {
      positions: Float32Array.of(-20, 24, -10, 20, 24, -10, 0, 24, 10),
      normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
      groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
    },
  };
}

function paintedCarriage(ldrawColor: number): PartAsset {
  const { mesh, ...carriage } = carriagePart();
  const indices = Uint32Array.of(0, 1, 2);
  return { ...carriage, mesh: { ...mesh, groups: [{ ldrawColor, indices }] } };
}

function trainModel(): ChunkInstances {
  return { ...chunkWithStuds(0, []), partIndex: Uint16Array.of(CARRIAGE_PART) };
}

function trackPart(): PartAsset {
  return {
    ...part("track", 0),
    role: "track",
    boundsMin: [-20, 0, -20],
    boundsMax: [20, 8, 20],
    mesh: { positions: new Float32Array(0), normals: new Float32Array(0), groups: [] },
  };
}

function palette(): PartPalette {
  return {
    detailed: { parts: [trackPart(), carriagePart()], studPrimitives: [studPrimitive()] },
    colors: plasticColors(
      Uint8Array.of(0xc9, 0x1a, 0x09, 0x00, 0x55, 0xbf),
      Uint8Array.of(255, 255),
    ),
    ldrawColors: new Map([
      [RED, { srgb: RED_SRGB, alpha: 255 }],
      [BLUE, { srgb: BLUE_SRGB, alpha: 255 }],
      [CLEAR_BLUE, { srgb: CLEAR_BLUE_SRGB, alpha: CLEAR_ALPHA }],
    ]),
  };
}

function placements(originX: number, originZ: number, sprite: number): PlanInstances {
  const pose = new Float32Array(PLAN_POSE_FLOATS);
  pose.set([10, 10, 8, 1]);
  return {
    originX,
    originZ,
    count: 1,
    sprite: Uint32Array.of(sprite),
    pose,
    rest: Float32Array.of(0),
    owner: Uint32Array.of(0),
    partStarts: Uint32Array.of(0, 1),
    parts: Uint32Array.of(0),
  };
}

function chunkWithStuds(originX: number, studMatrices: ReadonlyArray<number>): ChunkInstances {
  const count = studMatrices.length / 12;
  return {
    originX,
    originZ: 0,
    count: 1,
    partIndex: Uint16Array.of(0),
    colorIndex: Uint16Array.of(0),
    matrices: Float32Array.from(UPRIGHT),
    studs: {
      count,
      primitiveIndex: new Uint8Array(count),
      colorIndex: new Uint16Array(count),
      matrices: Float32Array.from(studMatrices),
    },
  };
}

function markerBox(minX: number): WorldBox {
  return { minX, minY: 0, minZ: 0, maxX: minX + 4, maxY: 3, maxZ: 20 };
}

const PLAN_EYE_HEIGHT_LDU = 40_000;
const PLAN_HALF_HEIGHT_LDU = 1280;
const PLAN_VIEW_WIDTH_PX = 1280;
const PLAN_VIEW_HEIGHT_PX = 960;
const NOTE_RGB = 0x2d6cdf;
const TRAIN = 1;
const CARRIAGE_PART = 1;
const CLOSE_STUD_PITCH_HALF_HEIGHT_LDU = 400;
const DISTANT_STUD_PITCH_HALF_HEIGHT_LDU = 1_600;
const MODEL_ON_ITS_BASEPLATE: WorldBox = {
  minX: -320,
  minY: 0,
  minZ: -320,
  maxX: 320,
  maxY: 120,
  maxZ: 320,
};

const PLAN_VIEW = new Float64Array(VIEW_FLOATS);

function lookDownAt(
  backend: ThreeSceneBackend,
  atX: number,
  atZ: number,
  halfHeight: number,
): void {
  writePerspectiveView(PLAN_VIEW, atX, PLAN_EYE_HEIGHT_LDU, atZ, atX, 0, atZ + 1);
  PLAN_VIEW[VIEW_PLAN_HALF_HEIGHT] = halfHeight;
  backend.setView(PLAN_VIEW);
}

function showThePlan(backend: ThreeSceneBackend): void {
  backend.resize(PLAN_VIEW_WIDTH_PX, PLAN_VIEW_HEIGHT_PX);
  lookDownAt(backend, 0, 0, PLAN_HALF_HEIGHT_LDU);
}

function showPlanLayers(backend: ThreeSceneBackend): void {
  backend["stageOverlays"]();
  backend["showLayersFor"](true);
  backend["noteShapes"].showFills(true);
}

function trainMeshes(backend: ThreeSceneBackend): ReadonlyArray<Mesh> {
  const meshes: Mesh[] = [];
  backend["vehicles"].get(TRAIN)?.group.traverse((object) => {
    if (object instanceof Mesh) meshes.push(object);
  });
  return meshes;
}

function drawnAt(order: ReadonlyArray<Object3D>, objects: ReadonlyArray<Object3D>): number[] {
  return objects.map((object) => order.indexOf(object));
}

function backendWithPalette(): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  backend.setPalette(palette());
  return backend;
}

function meshesOf(backend: ThreeSceneBackend): ReadonlyArray<Mesh | LineSegments> {
  return backend.plan.root.children.flatMap((batch) =>
    batch.children.filter((child) => child instanceof Mesh || child instanceof LineSegments),
  );
}

function isDots(object: Object3D): boolean {
  return object instanceof Mesh && object.geometry.hasAttribute("dotCentre");
}

function dotsPerChunk(backend: ThreeSceneBackend): number[] {
  return meshesOf(backend)
    .filter(isDots)
    .map(({ geometry }) => geometry.getAttribute("dotCentre").count);
}

function pointsDrawn(geometry: BufferGeometry): ReadonlyArray<Vector3> {
  const dots = geometry.getAttribute("dotCentre");
  const points = dots ?? geometry.getAttribute("position");
  return Array.from({ length: points.count }, (_, p) => {
    const at = new Vector3().fromBufferAttribute(points, p);
    if (!dots) return [at];
    const radius = dots.getW(p);
    return [-radius, radius].map((side) => at.clone().add(new Vector3(side, 0, side)));
  }).flat();
}

function transparent(mesh: Mesh | LineSegments): boolean {
  return !Array.isArray(mesh.material) && mesh.material.transparent;
}

function shadedTrack(backend: ThreeSceneBackend) {
  const meshes = meshesOf(backend);
  const deck = meshes.find(
    (mesh) =>
      mesh instanceof Mesh &&
      !mesh.geometry.hasAttribute("deckFrom") &&
      mesh.geometry.hasAttribute("color"),
  );
  const raisedCentre = meshes.find(
    (mesh) => mesh instanceof LineSegments && mesh.geometry.hasAttribute("color"),
  );
  const groundCentre = meshes.find(
    (mesh) =>
      mesh instanceof LineSegments &&
      !mesh.geometry.hasAttribute("color") &&
      mesh.material instanceof LineBasicNodeMaterial &&
      mesh.material.color.getHex() === GROUND_CENTRELINE_SRGB,
  );
  const edges = meshes.find((mesh) => mesh.geometry.hasAttribute("deckFrom"));
  const from = Array.from(edges?.geometry.getAttribute("deckFrom").array ?? []);
  const to = Array.from(edges?.geometry.getAttribute("deckTo").array ?? []);
  const count = (edges?.geometry as InstancedBufferGeometry | undefined)?.instanceCount ?? 0;
  return {
    deckPositions: Array.from(deck?.geometry.getAttribute("position").array ?? []),
    deckColors: Array.from(deck?.geometry.getAttribute("color").array ?? []),
    groundCentre: {
      positions: Array.from(groundCentre?.geometry.getAttribute("position").array ?? []),
      color:
        groundCentre?.material instanceof LineBasicNodeMaterial
          ? float32(groundCentre.material.color.toArray())
          : null,
    },
    raisedCentreColors: Array.from(raisedCentre?.geometry.getAttribute("color").array ?? []),
    edges: Array.from({ length: count }, (_, s) => [
      from[s * 4],
      from[s * 4 + 1],
      from[s * 4 + 2],
      to[s * 4],
      to[s * 4 + 2],
    ]),
  };
}

function blueSprite(): PlanSprite {
  return {
    glyph: glyph([BLUE], [[SAMPLES, 0]]),
    inheritedColor: RED,
    shiftX: 0,
    shiftY: 0,
    shiftZ: 0,
  };
}

function laidGlyphSprite(): PlanSprite {
  return { ...blueSprite(), glyph: glyph([INHERIT_COLOR], [[SAMPLES, 0]], TRACK_TOP_LDU) };
}

function laidTrackLines(): PlanPartLines {
  return {
    topY: TRACK_TOP_LDU,
    bottomY: 0,
    outline: Float32Array.of(0, 0, 20, 0),
    centre: new Float32Array(0),
    deck: new Float32Array(0),
    deckEdges: new Float32Array(0),
  };
}

function centredTrackLines(): PlanPartLines {
  return { ...laidTrackLines(), centre: Float32Array.of(0, 4, 20, 4) };
}

function closeToAll(values: ReadonlyArray<number>): ReadonlyArray<unknown> {
  return values.map((value) => expect.closeTo(value, 4));
}

function isGlyphDraw(draw: Renderable): draw is Mesh {
  return draw instanceof Mesh && draw.geometry.getAttribute("partRect") !== undefined;
}

function glyphDrawsOf(backend: ThreeSceneBackend): ReadonlyArray<Mesh> {
  return renderablesUnder(backend.plan.root).filter(isGlyphDraw);
}

function instanceVec4(draw: Mesh, name: string, instance: number): ReadonlyArray<number> {
  return Array.from(draw.geometry.getAttribute(name).array.slice(instance * 4, instance * 4 + 4));
}

function premultiplied(srgb: number, alpha: number): ReadonlyArray<number> {
  const color = new Color().setHex(srgb, SRGBColorSpace);
  return [color.r, color.g, color.b, 1].map((channel) => Math.round(channel * alpha * 255));
}

describe("the plan scene", () => {
  it("writes a glyph's pixels into the atlas with colour 16 in the placement's colour, and a laid part's in each piece's own colour, and coverage as premultiplied alpha, whenever the palette arrives", () => {
    const backend = new ThreeSceneBackend();
    backend.plan.setSprite(0, {
      glyph: glyph(
        [BLUE, INHERIT_COLOR, CLEAR_BLUE],
        [
          [SAMPLES, 1],
          [SAMPLES / 2, 0],
          [0, 0],
          [SAMPLES, 2],
        ],
      ),
      inheritedColor: RED,
      shiftX: 0,
      shiftY: 0,
      shiftZ: 0,
    });
    backend.setPalette(palette());
    backend.plan.setPartLines(0, laidTrackLines());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), new Float32Array(0));
    const shifted = [...UPRIGHT];
    shifted[3] = 40;
    backend.setChunk(7, {
      ...chunkWithStuds(0, []),
      count: 2,
      partIndex: Uint16Array.of(0, 0),
      colorIndex: Uint16Array.of(RED_PALETTE_INDEX, BLUE_PALETTE_INDEX),
      matrices: Float32Array.from([...UPRIGHT, ...shifted]),
    });
    backend.plan.prepare(planScale(1, 1));
    const page = backend.plan["atlas"].pages[0];
    const slot = backend.plan["slots"][0];
    if (!page || !slot) throw new Error("the glyph has no atlas slot");
    const texelAt = (x: number, y: number) =>
      Array.from(page.data.subarray((y * 4096 + x) * 4, (y * 4096 + x) * 4 + 4));
    const texels = Array.from({ length: 4 }, (_, column) =>
      texelAt(slot.texelX + column, slot.texelY),
    );
    const [laid] = glyphDrawsOf(backend);
    const laidFills = Array.from(
      { length: laid?.geometry.getAttribute("partAt").count ?? 0 },
      (_, instance) => {
        const [x = 0] = laid ? instanceVec4(laid, "partAt", instance) : [];
        const [texelX = 0, texelY = 0] = laid ? instanceVec4(laid, "partRect", instance) : [];
        return { x, fill: texelAt(texelX, texelY) };
      },
    ).toSorted((a, b) => a.x - b.x);

    expect({ texels, box: [slot.minX, slot.minZ, slot.maxX, slot.maxZ], laidFills }).toEqual({
      texels: [
        premultiplied(RED_SRGB, 1),
        premultiplied(BLUE_SRGB, 0.5),
        [0, 0, 0, 0],
        premultiplied(CLEAR_BLUE_SRGB, CLEAR_ALPHA / 255),
      ],
      box: [-2.5, 0, 7.5, 2.5],
      laidFills: [
        { x: 0, fill: premultiplied(RED_SRGB, 1) },
        { x: 40, fill: premultiplied(BLUE_SRGB, 1) },
      ],
    });
  });

  it("mixes a pixel's second colour in by the samples it shows", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, {
      ...blueSprite(),
      glyph: glyph([RED, BLUE], [[SAMPLES, 0, { blend: 1, share: SAMPLES / 4 }]]),
    });
    backend.plan.prepare(planScale(1, 1));
    const page = backend.plan["atlas"].pages[0];
    const slot = backend.plan["slots"][0];
    if (!page || !slot) throw new Error("the glyph has no atlas slot");
    const [red, blue] = [RED_SRGB, BLUE_SRGB].map((srgb) =>
      new Color().setHex(srgb, SRGBColorSpace),
    );
    if (!red || !blue) throw new Error("two colours");
    const mixed = red.lerp(blue, 1 / 4);
    const at = (slot.texelY * 4096 + slot.texelX) * 4;
    expect(Array.from(page.data.subarray(at, at + 4))).toEqual(
      [mixed.r, mixed.g, mixed.b, 1].map((channel) => Math.round(channel * 255)),
    );
  });

  it("draws a small model standing on a taller one's low ground before it, so the taller one's clear roof blends over it, each pixel at its own height, and the bare pixels round them at the nearest one's", () => {
    const backend = backendWithPalette();
    const [towerTop, groundDrop, carTop, rest] = [200, 192, 24, 8];
    backend.plan.setSprite(0, {
      ...blueSprite(),
      glyph: glyph(
        [BLUE],
        [
          [SAMPLES, 0],
          [0, 0],
          [0, 0],
          [0, 0],
          [SAMPLES, 0, { drop: groundDrop }],
        ],
        towerTop,
      ),
    });
    backend.plan.setSprite(1, {
      ...blueSprite(),
      shiftY: 4,
      glyph: glyph([BLUE], [[SAMPLES, 0]], carTop - 4),
    });
    backend.plan.setPlacements(0, { ...placements(0, 0, 1), rest: Float32Array.of(rest) });
    backend.plan.setPlacements(1, placements(CHUNK_LDU, 0, 0));
    backend.plan.prepare(planScale(1, 1));

    const [draw] = meshesOf(backend);
    const page = backend.plan["atlas"].pages[0];
    const slot = backend.plan["slots"][0];
    if (!(draw instanceof Mesh) || !page || !slot) throw new Error("the sprites have no draw");
    const dropAt = (column: number, row = 0) => {
      const at = ((slot.texelY + row) * 4096 + slot.texelX + column) * 2;
      return (page.dropData[at] ?? 0) * 256 + (page.dropData[at + 1] ?? 0);
    };
    expect({
      tops: [0, 1].map((n) => instanceVec4(draw, "spritePose", n)[2]),
      drops: [-1, 0, 1, 2, 3, 4, 5].map((column) => dropAt(column)),
      below: [0, 4].map((column) => dropAt(column, 1)),
    }).toEqual({
      tops: [rest + carTop, towerTop],
      drops: [0, 0, 0, 0, groundDrop, groundDrop, groundDrop],
      below: [0, groundDrop],
    });
  });

  it("draws every placement in an 8 × 8 chunk area with one draw for solid pixels and one for see-through ones, and drops the area once it's empty", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, blueSprite());
    for (let chunk = 0; chunk < 8; chunk++) {
      backend.plan.setPlacements(chunk, placements(chunk * CHUNK_LDU, 7 * CHUNK_LDU, 0));
    }
    backend.plan.setPlacements(8, placements(BATCH_LDU, 0, 0));
    backend.plan.prepare(planScale(1, 1));
    const drawn = meshesOf(backend).map(
      (mesh) => (mesh.geometry as InstancedBufferGeometry).instanceCount,
    );
    for (let chunk = 0; chunk <= 8; chunk++) backend.plan.deletePlacements(chunk);
    backend.plan.prepare(planScale(1, 1));

    expect({ drawn, afterDelete: meshesOf(backend).length }).toEqual({
      drawn: [8, 8, 1, 1],
      afterDelete: 0,
    });
  });

  it("draws the soft edges of every glyph after the solid pixels of all of them, so track laid on a baseplate shows no table at its edges", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, blueSprite());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), new Float32Array(0));
    backend.plan.setPartLines(0, centredTrackLines());
    backend.plan.setPlacements(0, placements(0, 0, 0));
    backend.setChunk(5, chunkWithStuds(0, []));
    backend.plan.prepare(planScale(1, 1));
    const passes = new Map<unknown, number[]>();
    for (const { geometry, renderOrder } of meshesOf(backend)) {
      if (!geometry.hasAttribute("spriteRect") && !geometry.hasAttribute("partRect")) continue;
      passes.set(geometry, [...(passes.get(geometry) ?? []), renderOrder]);
    }
    const [sprite = [], track = []] = [...passes.values()];

    expect([sprite.length, track.length]).toEqual([2, 2]);
    expect(Math.max(Math.min(...sprite), Math.min(...track))).toBeLessThan(
      Math.min(Math.max(...sprite), Math.max(...track)),
    );
  });

  it("draws each chunk's stud dots on their own, bounded by that chunk's studs", () => {
    const backend = backendWithPalette();
    const upright = [...UPRIGHT];
    upright[3] = 30;
    upright[11] = 50;
    backend.setChunk(0, chunkWithStuds(0, upright));
    backend.setChunk(3, chunkWithStuds(3 * CHUNK_LDU, upright));
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const dots = meshesOf(backend).filter(isDots);

    expect(
      dots.map((mesh) => {
        const geometry = mesh.geometry as InstancedBufferGeometry;
        const sphere = geometry.boundingSphere;
        return {
          count: geometry.instanceCount,
          centreX: Math.round(mesh.parent ? mesh.parent.position.x + (sphere?.center.x ?? 0) : 0),
          withinChunk: (sphere?.radius ?? Infinity) < CHUNK_LDU,
        };
      }),
    ).toEqual([
      { count: 1, centreX: 30, withinChunk: true },
      { count: 1, centreX: 3 * CHUNK_LDU + 30, withinChunk: true },
    ]);
  });

  it("dots only the studs that stand upright, at their tops, once studs are big enough to see", () => {
    const backend = backendWithPalette();
    const upright = [...UPRIGHT];
    upright[3] = 30;
    upright[7] = 8;
    upright[11] = 50;
    backend.setChunk(3, chunkWithStuds(CHUNK_LDU, [...upright, ...ON_ITS_SIDE]));
    backend.plan.prepare(planScale(1, 1));
    const shownWhileSmall = meshesOf(backend).some((mesh) => mesh.visible);
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const [dots] = meshesOf(backend);
    const shown = dots?.visible;
    const geometry = dots?.geometry as InstancedBufferGeometry | undefined;
    backend.plan.prepare(planScale(1, 1));

    expect({
      shownWhileSmall,
      shown,
      shownWhileSmallAgain: dots?.visible,
      count: geometry?.instanceCount,
      centre: Array.from(geometry?.getAttribute("dotCentre").array ?? []),
    }).toEqual({
      shownWhileSmall: false,
      shown: true,
      shownWhileSmallAgain: false,
      count: 1,
      centre: [CHUNK_LDU + 30, 8 + STUD_TOP_LDU, 50, STUD_RADIUS_LDU],
    });
  });

  it("dots a see-through stud at its colour's own alpha", () => {
    const backend = backendWithPalette();
    const { detailed, ldrawColors } = palette();
    backend.setPalette({
      detailed,
      ldrawColors,
      colors: plasticColors(
        Uint8Array.of(0xc9, 0x1a, 0x09, 0x00, 0x55, 0xbf),
        Uint8Array.of(255, CLEAR_ALPHA),
      ),
    });
    const chunk = chunkWithStuds(0, [...UPRIGHT, ...UPRIGHT]);
    backend.setChunk(0, {
      ...chunk,
      studs: { ...chunk.studs, colorIndex: Uint16Array.of(0, 1) },
    });
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const dots = meshesOf(backend).find((mesh) => mesh.geometry.hasAttribute("dotColor"));
    const [, , , opaque, , , , clear] = dots?.geometry.getAttribute("dotColor").array ?? [];

    expect([opaque, clear].map((alpha) => Math.round((alpha ?? 0) * 255))).toEqual([
      255,
      CLEAR_ALPHA,
    ]);
  });

  it("builds an area's dots once the view is close enough to show them and shows any of it, however wide the view", () => {
    const backend = backendWithPalette();
    backend.resize(WIDE_VIEW_WIDTH_PX, WIDE_VIEW_HEIGHT_PX);
    const overhanging = [...UPRIGHT];
    overhanging[TRANSLATION_X] = -OVERHANG_LDU;
    backend.setChunk(0, chunkWithStuds(0, UPRIGHT));
    backend.setChunk(1, chunkWithStuds(FAR_AREA_LDU, [...overhanging, ...overhanging]));
    backend.setChunk(2, {
      ...chunkWithStuds(0, [...UPRIGHT, ...UPRIGHT, ...UPRIGHT]),
      originZ: FAR_AREA_LDU,
    });
    const dotsFrom = (atX: number, atZ: number, halfHeight: number) => {
      lookDownAt(backend, atX, atZ, halfHeight);
      showPlanLayers(backend);
      return dotsPerChunk(backend);
    };

    expect({
      whole: dotsFrom(0, 0, PLAN_HALF_HEIGHT_LDU),
      first: dotsFrom(CHUNK_LDU, CHUNK_LDU, STUDS_SHOW_HALF_HEIGHT_LDU),
      studAtTheEdge: dotsFrom(
        FAR_AREA_LDU - OVERHANG_LDU - WIDE_VIEW_HALF_WIDTH_LDU,
        CHUNK_LDU,
        STUDS_SHOW_HALF_HEIGHT_LDU,
      ),
      last: dotsFrom(CHUNK_LDU, FAR_AREA_LDU, STUDS_SHOW_HALF_HEIGHT_LDU),
    }).toEqual({
      whole: [],
      first: [1],
      studAtTheEdge: [1, 2],
      last: [1, 2, 3],
    });
  });

  it("keeps an area's dots through an edit there", () => {
    const backend = backendWithPalette();
    const dotsAfter = (chunk: number) => {
      backend.setChunk(chunk, chunkWithStuds(chunk * CHUNK_LDU, UPRIGHT));
      backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
      return dotsPerChunk(backend);
    };

    expect([dotsAfter(0), dotsAfter(1)]).toEqual([[1], [1, 1]]);
  });

  it("bounds the whole of every line and dot, so none is culled while part of it is in view", () => {
    const backend = backendWithPalette();
    backend.plan.setPartLines(0, raisedTestLines());
    backend.setChunk(1, {
      ...chunkWithStuds(0, UPRIGHT),
      matrices: Float32Array.from(placedAt(HIGH_DECK_LDU, 300)),
    });
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const culled = meshesOf(backend).filter((mesh) => mesh.frustumCulled);
    const outside = culled.filter(({ geometry }) => {
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const { center, radius } = geometry.boundingSphere ?? new Sphere();
      return pointsDrawn(geometry).some((at) => at.distanceTo(center) > radius + ROUNDING_LDU);
    });

    expect({ culled: culled.length, outside }).toEqual({ culled: 3, outside: [] });
  });

  it("keeps edge markers of distant chunks in their own draws and rebuilds only the chunk whose markers changed", () => {
    const backend = backendWithPalette();
    const near = { box: markerBox(0), kind: "joined" } as const;
    const far = { box: markerBox(3 * CHUNK_LDU), kind: "open" } as const;
    backend.setMarkers([near, far]);
    const [overlays] = backend.plan.root.children;
    const [markers] = overlays?.children ?? [];
    const before = [...(markers?.children ?? [])];
    backend.setMarkers([
      { ...near, box: { ...near.box } },
      { box: markerBox(3 * CHUNK_LDU + 20), kind: "open" },
    ]);
    const after = markers?.children ?? [];
    const bounds = before.map((mesh) => {
      const sphere = (mesh as Mesh).geometry.boundingSphere;
      return sphere ? Math.round(mesh.position.x + sphere.center.x) : null;
    });

    expect({
      draws: before.length,
      bounds,
      keptNear: after[0] === before[0],
      keptFar: after[1] === before[1],
    }).toEqual({
      draws: 2,
      bounds: [2, 3 * CHUNK_LDU + 2],
      keptNear: true,
      keptFar: false,
    });
  });

  it("draws every edge marker in one world-wide draw at the far tier and in chunk tiles once zoomed in", () => {
    const backend = backendWithPalette();
    backend.setMarkers([
      { box: markerBox(0), kind: "joined" },
      { box: markerBox(3 * CHUNK_LDU), kind: "open" },
      { box: markerBox(6 * CHUNK_LDU), kind: "ramp" },
    ]);
    const [overlays] = backend.plan.root.children;
    const drawn = () =>
      (overlays?.children ?? [])
        .filter((group) => group.visible)
        .flatMap((group) => group.children.filter((mesh) => mesh.visible))
        .map((mesh) => (mesh as Mesh).geometry as InstancedBufferGeometry)
        .filter((geometry) => geometry.hasAttribute("markerBox"))
        .map((geometry) => geometry.instanceCount);
    backend.plan.prepare(planScale(1, 20));
    const farOut = drawn();
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 0.5));
    const near = drawn();
    backend.plan.prepare(planScale(1, 20));
    const farAgain = drawn();

    expect({ farOut, near, farAgain }).toEqual({
      farOut: [3],
      near: [1, 1, 1],
      farAgain: [3],
    });
  });

  it("updates the far tier's world-wide marker draw when markers change and keeps it when they don't", () => {
    const backend = backendWithPalette();
    const near = { box: markerBox(0), kind: "joined" } as const;
    const far = { box: markerBox(3 * CHUNK_LDU), kind: "open" } as const;
    backend.setMarkers([near, far]);
    const [overlays] = backend.plan.root.children;
    const world = () => {
      backend.plan.prepare(planScale(1, 20));
      return (overlays?.children ?? [])
        .filter((group) => group.visible)
        .flatMap((group) => group.children)
        .filter((mesh) => (mesh as Mesh).geometry.hasAttribute("markerBox")) as Mesh[];
    };
    const [first] = world();
    backend.setMarkers([
      { ...near, box: { ...near.box } },
      { ...far, box: { ...far.box } },
    ]);
    const [unchanged] = world();
    backend.setMarkers([
      near,
      { ...far, kind: "mismatch" },
      { box: markerBox(6 * CHUNK_LDU), kind: "flush" },
    ]);
    const [changed] = world();
    const geometry = changed?.geometry as InstancedBufferGeometry | undefined;
    const colors = Array.from(geometry?.getAttribute("markerColor").array ?? []);
    const [red = 0, green = 0, blue = 0] = new Color(0xe0202a).toArray();

    expect({
      keptWhenUnchanged: unchanged === first,
      draws: world().length,
      count: geometry?.instanceCount,
      showsChangedKind: colors.some(
        (_, i) =>
          i % 4 === 0 &&
          Math.abs((colors[i] ?? 0) - red) < 1e-6 &&
          Math.abs((colors[i + 1] ?? 0) - green) < 1e-6 &&
          Math.abs((colors[i + 2] ?? 0) - blue) < 1e-6,
      ),
    }).toEqual({
      keptWhenUnchanged: true,
      draws: 1,
      count: 3,
      showsChangedKind: true,
    });
  });

  it("draws every edge marker as one instanced draw, at its box's top in its kind's colour", () => {
    const backend = backendWithPalette();
    backend.setMarkers([
      { box: markerBox(0), kind: "joined" },
      { box: markerBox(20), kind: "open" },
      { box: markerBox(40), kind: "flush" },
      { box: markerBox(60), kind: "mismatch" },
    ]);
    const [overlays] = backend.plan.root.children;
    const [markers] = overlays?.children ?? [];
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const meshes = markers?.children ?? [];
    const geometry = (meshes[0] as Mesh | undefined)?.geometry as InstancedBufferGeometry;
    const colors = Array.from(geometry.getAttribute("markerColor").array);
    const kindColors = [0x1fbf4a, 0xffb000, 0x2f7fe0, 0xe0202a].flatMap((srgb) => [
      ...new Color(srgb).toArray(),
      3,
    ]);

    expect({
      shown: markers?.visible,
      draws: meshes.length,
      count: geometry.instanceCount,
      colors,
    }).toEqual({
      shown: true,
      draws: 1,
      count: 4,
      colors: Array.from(Float32Array.from(kindColors)),
    });
  });

  it("draws track lines after a model's glyph, the centreline over it whatever its height and the outline only where nothing stands higher, so a train on the track covers its sleepers' lines", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, blueSprite());
    const roofHigh = placements(0, 0, 0);
    roofHigh.pose[2] = 200;
    backend.plan.setPlacements(0, roofHigh);
    backend.plan.setPartLines(0, centredTrackLines());
    backend.setChunk(5, chunkWithStuds(0, []));
    backend.plan.prepare(planScale(1, 1));
    const meshes = meshesOf(backend);
    const glyphs = meshes.filter((mesh) => mesh instanceof Mesh);
    const lines = meshes.filter((mesh) => mesh instanceof LineSegments);
    const lowestLine = Math.min(
      ...lines.flatMap((mesh) => {
        const position = mesh.geometry.getAttribute("position");
        return Array.from({ length: position.count }, (_, v) => position.getY(v));
      }),
    );

    expect({
      glyphAboveTheLines: 200 > lowestLine,
      linesAfterGlyphsInTheirPass: lines.every((line) =>
        glyphs.every(
          (sprite) =>
            line.renderOrder > sprite.renderOrder && transparent(line) === transparent(sprite),
        ),
      ),
      linesIgnoreGlyphDepth: lines.map(
        (line) => !Array.isArray(line.material) && line.material.depthFunc === AlwaysDepth,
      ),
    }).toEqual({
      glyphAboveTheLines: true,
      linesAfterGlyphsInTheirPass: true,
      linesIgnoreGlyphDepth: [false, true],
    });
  });

  it("in the 2D plan, draws a selected placement's red issue outline over its selection fill, halo and core", () => {
    const backend = backendWithPalette();
    showThePlan(backend);
    backend.setSelectionBoxes([MODEL_ON_ITS_BASEPLATE]);
    backend.setIssueBoxes([MODEL_ON_ITS_BASEPLATE]);
    showPlanLayers(backend);
    const order = drawOrder(backend["scene"], backend["camera"]);
    const selection = drawnAt(order, backend["planSelection"].group.children);
    const issueOutlines = drawnAt(
      order,
      backend["issueObjects"].map((anchored) => anchored.object),
    );

    expect({
      selectionDrawn: selection.length === 3 && selection.every((index) => index >= 0),
      issueOutlineDrawn: issueOutlines.length === 1 && issueOutlines.every((index) => index >= 0),
      issueOutlineOverSelection: Math.min(...issueOutlines) > Math.max(...selection),
    }).toEqual({ selectionDrawn: true, issueOutlineDrawn: true, issueOutlineOverSelection: true });
  });

  it("in the 2D plan, draws rulers, notes with their arrows, the precise ghost's outline and its verdict's footprint over laid track and the selection", () => {
    const backend = backendWithPalette();
    showThePlan(backend);
    backend.plan.setSprite(0, blueSprite());
    backend.plan.setPlacements(0, placements(0, 0, 0));
    backend.plan.setPartLines(0, centredTrackLines());
    backend.setChunk(5, chunkWithStuds(0, []));
    backend.setSelectionBoxes([MODEL_ON_ITS_BASEPLATE]);
    backend.setGuides([{ kind: "ruler", ax: -400, ay: 8, az: 2, bx: 400, by: 8, bz: 2 }]);
    backend.setNoteShapes({
      y: 8,
      areas: [{ outline: Float64Array.of(-40, -40, 40, -40, 40, 40, -40, 40), rgb: NOTE_RGB }],
      paths: [{ points: Float64Array.of(-200, 60, 0, 2, 10, 0), closed: false, rgb: NOTE_RGB }],
    });
    backend.setGhost(chunkWithStuds(0, []));
    backend.placeGhost(0, 0, 0, 0);
    backend.setGhostVerdict({ tone: "refused", hit: null, precise: true, blockers: [] });
    showPlanLayers(backend);
    const order = drawOrder(backend["scene"], backend["camera"]);
    const below = drawnAt(order, [
      ...meshesOf(backend).filter((mesh) => mesh instanceof LineSegments),
      ...backend["planSelection"].group.children,
    ]);
    const above = drawnAt(order, [
      backend["guides"].lines,
      backend["noteShapes"].fills,
      backend["noteShapes"].lines,
      backend["ghostOutline"],
      ...(backend["ghostFootprint"]?.children ?? []),
    ]);

    expect({
      trackAndSelectionDrawn: below.length === 5 && below.every((index) => index >= 0),
      overlaysDrawn: above.length === 6 && above.every((index) => index >= 0),
      overlaysOverTrackAndSelection: Math.min(...above) > Math.max(...below),
    }).toEqual({
      trackAndSelectionDrawn: true,
      overlaysDrawn: true,
      overlaysOverTrackAndSelection: true,
    });
  });

  it("in the 2D plan, draws a train on laid track over the track's lines and under the selection, and back among the opaque parts in 3D", () => {
    const backend = backendWithPalette();
    showThePlan(backend);
    backend.plan.setSprite(0, blueSprite());
    backend.plan.setPlacements(0, placements(0, 0, 0));
    backend.plan.setPartLines(0, centredTrackLines());
    backend.setChunk(5, chunkWithStuds(0, []));
    backend.setVehicle(TRAIN, trainModel());
    backend.setVehiclePose(TRAIN, 0, 8, 0, 0);
    backend.setSelectionBoxes([MODEL_ON_ITS_BASEPLATE]);
    showPlanLayers(backend);
    const train = trainMeshes(backend);
    const order = drawOrder(backend["scene"], backend["camera"]);
    const trainDrawn = drawnAt(order, train);
    const trackLines = drawnAt(
      order,
      meshesOf(backend).filter((mesh) => mesh instanceof LineSegments),
    );
    const selection = drawnAt(order, backend["planSelection"].group.children);
    const inPlan = {
      trainDrawn: train.length > 0 && trainDrawn.every((index) => index >= 0),
      trainOverTrackLines: Math.min(...trainDrawn) > Math.max(...trackLines),
      trainUnderSelection: Math.max(...trainDrawn) < Math.min(...selection),
    };
    backend["showLayersFor"](false);

    expect({
      inPlan,
      in3d: train.every(
        (mesh) =>
          !Array.isArray(mesh.material) && !mesh.material.transparent && mesh.renderOrder === 0,
      ),
    }).toEqual({
      inPlan: { trainDrawn: true, trainOverTrackLines: true, trainUnderSelection: true },
      in3d: true,
    });
  });

  it.each([
    ["detailed", CLOSE_STUD_PITCH_HALF_HEIGHT_LDU, RED, CLEAR_BLUE],
    ["far", DISTANT_STUD_PITCH_HALF_HEIGHT_LDU, CLEAR_BLUE, RED],
  ] as const)(
    "in the 2D plan, draws a carriage over the track's lines where only its %s mesh is painted opaque and its other one clear",
    (_, halfHeight, detailed, far) => {
      const backend = backendWithPalette();
      backend.setFarStuds([studPrimitive()]);
      backend.setPartMeshes([
        { index: CARRIAGE_PART, level: "detailed", part: paintedCarriage(detailed) },
        { index: CARRIAGE_PART, level: "far", part: paintedCarriage(far) },
      ]);
      showThePlan(backend);
      PLAN_VIEW[VIEW_PLAN_HALF_HEIGHT] = halfHeight;
      backend.setView(PLAN_VIEW);
      backend.plan.setPartLines(0, centredTrackLines());
      backend.setChunk(5, chunkWithStuds(0, []));
      backend.setVehicle(TRAIN, trainModel());
      backend.setVehiclePose(TRAIN, 0, 8, 0, 0);
      showPlanLayers(backend);
      const train = trainMeshes(backend);
      const order = drawOrder(backend["scene"], backend["camera"]);
      const trackLines = drawnAt(
        order,
        meshesOf(backend).filter((mesh) => mesh instanceof LineSegments),
      );

      expect({
        opaque: train.map((mesh) => !transparent(mesh)),
        overTrackLines: Math.min(...drawnAt(order, train)) > Math.max(...trackLines),
      }).toEqual({ opaque: [true], overTrackLines: true });
    },
  );

  it("lets the renderer release every sprite, laid glyph, dot and line draw an area's rebuilds drop, and leaves another area, and the materials both draw with, drawing", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, blueSprite());
    backend.plan.setPartLines(0, laidTrackLines());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), new Float32Array(0));
    const upright = [...UPRIGHT];
    upright[7] = 8;
    backend.plan.setPlacements(100, placements(BATCH_LDU, 0, 0));
    backend.setChunk(101, chunkWithStuds(BATCH_LDU, upright));
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const otherArea = renderablesUnder(backend.plan.root);
    const otherDrawn = drawState(otherArea);
    const watch = new DisposeWatch();
    watch.watch(otherArea);
    const glyphDraws = new Set<Mesh>();

    for (let rebuild = 0; rebuild < REBUILDS; rebuild++) {
      backend.plan.setPlacements(1, placements(rebuild * STUD_RADIUS_LDU, 0, 0));
      backend.setChunk(2, chunkWithStuds(0, upright));
      backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
      watch.watch(renderablesUnder(backend.plan.root));
      for (const draw of glyphDrawsOf(backend)) glyphDraws.add(draw);
    }
    backend.plan.deletePlacements(1);
    backend.deleteChunk(2);
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const live = renderablesUnder(backend.plan.root);
    const dropped = watch.dropped(live);
    const droppedGlyphDraws = [...glyphDraws].filter((draw) => !live.includes(draw));
    const glyphGeometryKept = droppedGlyphDraws.filter(
      (draw) => !watch.disposedAmong([draw]).includes("Mesh geometry"),
    );

    expect({
      droppedUndisposed: dropped.kept,
      otherArea: drawState(otherArea),
      otherAreaDisposed: watch.disposedAmong(otherArea),
      glyphGeometryKept: glyphGeometryKept.length,
    }).toEqual({
      droppedUndisposed: 0,
      otherArea: otherDrawn,
      otherAreaDisposed: [],
      glyphGeometryKept: 0,
    });
    expect(dropped.disposed).toBeGreaterThan(0);
    expect(droppedGlyphDraws.length).toBeGreaterThan(0);
  });

  it("outlines and fills a part with plan lines wherever a chunk places it, in the part's own pose", () => {
    const backend = backendWithPalette();
    backend.plan.setPartLines(0, laidTrackLines());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), new Float32Array(0));
    const c = Math.cos(TURN_22_5_DEGREES);
    const s = Math.sin(TURN_22_5_DEGREES);
    const turned = [c, 0, s, 100, 0, 1, 0, 0, -s, 0, c, 200];
    const placed = (x: number, z: number): ReadonlyArray<number> => [
      c * x + s * z + 100,
      TRACK_TOP_LDU,
      -s * x + c * z + 200,
    ];
    backend.setChunk(5, { ...chunkWithStuds(0, []), matrices: Float32Array.from(turned) });
    backend.plan.prepare(planScale(1, 1));
    const outline = meshesOf(backend).find((draw) => draw instanceof LineSegments);
    const [fill] = glyphDrawsOf(backend);
    const [minX = 0, minZ = 0, maxX = 0, maxZ = 0] = fill ? instanceVec4(fill, "partBox", 0) : [];
    const [xx = 0, zx = 0, xz = 0, zz = 0] = fill ? instanceVec4(fill, "partAxes", 0) : [];
    const [atX = 0, atY = 0, atZ = 0] = fill ? instanceVec4(fill, "partAt", 0) : [];
    const boxCorners = [
      [minX, minZ],
      [maxX, minZ],
      [maxX, maxZ],
      [minX, maxZ],
    ] as const;

    expect({
      outline: Array.from(outline?.geometry.getAttribute("position").array ?? []),
      fillCorners: boxCorners.flatMap(([x, z]) => [
        xx * x + zx * z + atX,
        atY,
        xz * x + zz * z + atZ,
      ]),
    }).toEqual({
      outline: closeToAll([...placed(0, 0), ...placed(20, 0)]),
      fillCorners: closeToAll(boxCorners.flatMap(([x, z]) => placed(x, z))),
    });
  });

  it("washes each placement's glyph with its owner's tint, leaves an owner with none as it is, and drops every wash when tints are cleared", () => {
    const RED_TINT = 0xff0000;
    const TINTED_OWNER = 1;
    const backend = backendWithPalette();
    backend.plan.setSprite(0, laidGlyphSprite());
    backend.plan.setPlacements(0, {
      originX: 0,
      originZ: 0,
      count: 2,
      sprite: Uint32Array.of(0, 0),
      pose: Float32Array.of(0, 0, 8, 0, 100, 0, 8, 0),
      rest: Float32Array.of(0, 0),
      owner: Uint32Array.of(TINTED_OWNER, 2),
      partStarts: Uint32Array.of(0, 0, 0),
      parts: Uint32Array.of(),
    });
    const washes = () => {
      backend.plan.prepare(planScale(1, 1));
      const tints = new Set(
        meshesOf(backend).map((mesh) => mesh.geometry.getAttribute("spriteTint")),
      );
      return [...tints].flatMap((tint) => (tint ? Array.from(tint.array) : []));
    };
    const before = washes();
    backend.plan.setOwnerTints({ tintOf: (owner) => (owner === TINTED_OWNER ? RED_TINT : null) });
    const washed = washes();
    backend.plan.setOwnerTints(null);

    expect(before).toEqual(Array.from({ length: 8 }, () => 0));
    expect(washed.slice(0, 3)).toEqual([1, 0, 0]);
    expect(washed[3]).toBeGreaterThan(0);
    expect(washed.slice(4)).toEqual([0, 0, 0, 0]);
    expect(washes()).toEqual(before);
  });

  it("draws a raised part over a deck tinted for its own height level, or mixed between the two nearest levels, under casing strokes outside its edges, colours its centreline by height, and leaves a part on the table as before", () => {
    const backend = backendWithPalette();
    backend.plan.setPartLines(0, raisedTestLines());
    backend.plan.setTrackLevels(Float64Array.of(LOW_DECK_LDU, HIGH_DECK_LDU));
    backend.setChunk(5, {
      ...chunkWithStuds(0, []),
      count: 3,
      partIndex: Uint16Array.of(0, 0, 0),
      colorIndex: Uint16Array.of(0, 0, 0),
      matrices: Float32Array.from([
        ...placedAt(0, 0),
        ...placedAt(LOW_DECK_LDU, 100),
        ...placedAt(HIGH_DECK_LDU, 200),
      ]),
    });
    backend.plan.prepare(planScale(1, 1));
    const drawn = shadedTrack(backend);
    backend.plan.setTrackLevels(Float64Array.of(HIGH_DECK_LDU));
    backend.plan.prepare(planScale(1, 1));
    const oneLevel = shadedTrack(backend);
    const low = toneColors(0, 2);
    const high = toneColors(1, 2);
    const ground = float32(new Color(GROUND_CENTRELINE_SRGB).toArray());
    const deckAt = (yLdu: number, zLdu: number) =>
      DECK_POINTS.flatMap(([x, z]) => [x, yLdu + DECK_MID_LDU, z + zLdu]);

    expect(drawn).toEqual({
      deckPositions: [...deckAt(LOW_DECK_LDU, 100), ...deckAt(HIGH_DECK_LDU, 200)],
      deckColors: [...DECK_POINTS.flatMap(() => low.fill), ...DECK_POINTS.flatMap(() => high.fill)],
      groundCentre: { positions: [0, DECK_TOP_LDU, 0, 20, DECK_TOP_LDU, 0], color: ground },
      raisedCentreColors: [...low.ink, ...low.ink, ...high.ink, ...high.ink],
      edges: [
        [0, LOW_DECK_LDU + DECK_TOP_LDU, 105, 20, 105],
        [20, LOW_DECK_LDU + DECK_TOP_LDU, 95, 0, 95],
        [0, HIGH_DECK_LDU + DECK_TOP_LDU, 205, 20, 205],
        [20, HIGH_DECK_LDU + DECK_TOP_LDU, 195, 0, 195],
      ],
    });
    const foot = new Color(trackRampFootTone().fillSrgb);
    const lowOnOneLevel = foot
      .clone()
      .lerp(new Color(trackLevelTone(0, 1).fillSrgb), LOW_DECK_LDU / HIGH_DECK_LDU);
    expect(oneLevel.deckColors).toEqual([
      ...DECK_POINTS.flatMap(() => float32(lowOnOneLevel.toArray())),
      ...DECK_POINTS.flatMap(() => toneColors(0, 1).fill),
    ]);
  });

  it("draws a raised part's deck above the studs it can stand on and below everything the part itself shows", () => {
    const backend = backendWithPalette();
    backend.plan.setPartLines(0, { ...raisedTestLines(), topY: RAIL_TOP_LDU });
    backend.setChunk(5, {
      ...chunkWithStuds(0, []),
      matrices: Float32Array.from(placedAt(HIGH_DECK_LDU, 0)),
    });
    backend.plan.prepare(planScale(1, 1));
    const { deckPositions } = shadedTrack(backend);
    const heights = deckPositions.filter((_, i) => i % 3 === 1).map((y) => y - HIGH_DECK_LDU);

    expect(heights).toHaveLength(DECK_POINTS.length);
    expect(Math.min(...heights)).toBeGreaterThan(STUD_HEIGHT_LDU);
    expect(Math.max(...heights)).toBeLessThan(SLEEPER_TOP_LDU);
  });

  it("leaves a held modular's street side to the held glyph's own arrow in the 2D plan, hiding the 3D ghost's arrow there, and shows it again in 3D", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, blueSprite());
    const street = { x: 320, yLdu: 8, z: 0, outwardX: 1, outwardZ: 0, halfLength: 300 };
    backend.setGhost(chunkWithStuds(0, []), 0, null, {
      count: 0,
      x: new Float64Array(0),
      z: new Float64Array(0),
      outwardX: new Int8Array(0),
      outwardZ: new Int8Array(0),
      kind: new Uint8Array(0),
      streets: [street],
    });
    backend.placeGhost(0, 0, 0, 0);
    const arrow: Mesh | null = backend["ghostStreets"];
    showThePlan(backend);
    showPlanLayers(backend);
    const inPlan = { drawsHeld: backend.plan.drawsHeld(), arrowShown: arrow?.visible };
    backend["showLayersFor"](false);

    expect({ inPlan, arrowShownIn3d: arrow?.visible }).toEqual({
      inPlan: { drawsHeld: true, arrowShown: false },
      arrowShownIn3d: true,
    });
  });

  it("draws a moved ghost from glyphs only once every member has one, and shows none while any is missing so the 3D ghost alone stands in", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, blueSprite());
    const ghost = chunkWithStuds(0, []);
    const drawnWith = (sprites: ReadonlyArray<number>) => {
      backend.plan.holdGlyphs(ghost, {
        sprites: sprites.map((sprite, at) => ({ sprite, x: at * 40, z: 0, rot: 0 })),
        parts: null,
        studs: null,
      });
      backend.plan.placeHeld(0, 0, 0, 0);
      backend.plan.prepare(planScale(1, 1));
      return { drawsHeld: backend.plan.drawsHeld(), visible: backend.plan["held"].group.visible };
    };

    expect({ missingOne: drawnWith([0, 1]), allDrawn: drawnWith([0]) }).toEqual({
      missingOne: { drawsHeld: false, visible: false },
      allDrawn: { drawsHeld: true, visible: true },
    });
  });

  it("draws a held laid part in the colour its instance has, as the plan draws it once laid", () => {
    const backend = backendWithPalette();
    backend.plan.setPartLines(0, laidTrackLines());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), Float32Array.of(0, 0, 20, 0));
    const inBlue = { ...chunkWithStuds(0, []), colorIndex: Uint16Array.of(BLUE_PALETTE_INDEX) };
    backend.plan.holdGlyphs(inBlue, {
      parts: Uint8Array.of(GHOST_PART_PLAIN),
      studs: null,
    });
    backend.plan.placeHeld(0, 0, 0, 0);
    backend.plan.prepare(planScale(1, 1));

    const held = renderablesUnder(backend.plan["held"].group).find(
      (draw): draw is Mesh => draw instanceof Mesh && draw.geometry.hasAttribute("ghostRect"),
    );
    const [texelX = 0, texelY = 0] = held ? instanceVec4(held, "ghostRect", 0) : [];
    const page = backend.plan["atlas"].pages[0];
    const at = (texelY * (page?.texture.image.width ?? 0) + texelX) * 4;
    expect(Array.from(page?.data.slice(at, at + 4) ?? [])).toEqual(premultiplied(BLUE_SRGB, 1));
  });

  it("draws the faded track of a level below the chosen one under the chosen level, and the faded track of a level above it over the chosen level", () => {
    const backend = new ThreeSceneBackend();
    backend.setPalette(palette());
    backend.plan.setPartLines(0, laidTrackLines());
    backend.setChunk(7, {
      ...chunkWithStuds(0, []),
      count: 3,
      partIndex: Uint16Array.of(0, 0, 0),
      colorIndex: Uint16Array.of(0, 0, 0),
      matrices: Float32Array.from([...raisedTo(0), ...raisedTo(72), ...raisedTo(144)]),
    });
    backend.plan.setLevelBand(72, 144);
    backend.plan.prepare(planScale(1, 1));
    const orders = new Map<number, number>();
    for (const draw of meshesOf(backend)) {
      if (!(draw instanceof LineSegments)) continue;
      const ys = draw.geometry.getAttribute("position").array.filter((_, i) => i % 3 === 1);
      const level = Math.min(...ys);
      orders.set(level, Math.min(orders.get(level) ?? Number.POSITIVE_INFINITY, draw.renderOrder));
    }
    const lower = orders.get(TRACK_TOP_LDU) ?? Number.NaN;
    const chosen = orders.get(72 + TRACK_TOP_LDU) ?? Number.NaN;
    const upper = orders.get(144 + TRACK_TOP_LDU) ?? Number.NaN;

    expect(lower).toBeLessThan(chosen);
    expect(chosen).toBeLessThan(upper);
  });

  it("with a level chosen, draws a see-through part at its colour's opacity and after the solid ones, so what stands under it shows", () => {
    const backend = new ThreeSceneBackend();
    backend.setPalette({
      ...palette(),
      colors: plasticColors(
        Uint8Array.of(0xc9, 0x1a, 0x09, 0x00, 0x55, 0xbf),
        Uint8Array.of(255, CLEAR_ALPHA),
      ),
    });
    backend.setChunk(7, {
      ...chunkWithStuds(0, []),
      count: 2,
      partIndex: Uint16Array.of(CARRIAGE_PART, CARRIAGE_PART),
      colorIndex: Uint16Array.of(BLUE_PALETTE_INDEX, RED_PALETTE_INDEX),
      matrices: Float32Array.from([...raisedTo(0), ...raisedTo(0)]),
    });
    backend.plan.setLevelBand(0, 72);
    backend.plan.prepare(planScale(1, 1));
    const drawn = meshesOf(backend)
      .filter((mesh) => mesh instanceof InstancedMesh)
      .toSorted((a, b) => a.renderOrder - b.renderOrder);

    expect(
      drawn.map(({ material }) => (Array.isArray(material) ? null : material.opacity)),
    ).toEqual([1, CLEAR_ALPHA / 255]);
    expect(new Set(drawn.map((mesh) => mesh.renderOrder)).size).toBe(2);
  });

  it("hides the studs of a laid part no model owns until that part's mesh arrives", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    backend.expectMesh(0);
    const chunk = chunkWithStuds(0, UPRIGHT);
    backend.setChunk(7, {
      ...chunk,
      studOwners: Uint32Array.of((STUD_OF_UNOWNED_PART | 0) >>> 0),
    });
    const studBases = () => {
      const bases: number[] = [];
      for (const row of backend["chunks"].get(7)?.meshes ?? []) {
        if (!(row instanceof StudMesh)) continue;
        const basis = row.studBasisAndColorIndex.array;
        for (let i = 0; i < row.near.instanceCount; i++) {
          const index = (basis[i] ?? 0) & 0xffff;
          const columns = backend["studBases"].columns;
          bases.push(columns.subarray(index * 12, index * 12 + 12).some((v) => v !== 0) ? 1 : 0);
        }
      }
      return bases;
    };
    const waiting = studBases();
    backend.settleMissingMesh(0);
    const settled = studBases();
    expect({ waiting, settled }).toEqual({ waiting: [0], settled: [1] });
  });

  it("shows a model's studs in every area they reach once its only part arrives, whichever area loads first", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    backend.expectMesh(0);
    const owner = 5;
    const partArea = 2;
    const studOwners = Uint32Array.of(owner);
    const withPart = {
      ...chunkWithStuds(0, UPRIGHT),
      owners: Uint32Array.of(owner),
      studOwners,
    };
    const studsOnly = {
      ...withPart,
      count: 0,
      partIndex: new Uint16Array(0),
      colorIndex: new Uint16Array(0),
      matrices: new Float32Array(0),
      owners: new Uint32Array(0),
    };
    const areas = [0, 1, partArea, 3];
    for (const key of areas) backend.setChunk(key, key === partArea ? withPart : studsOnly);
    const studsShown = () =>
      areas.map((key) => {
        const row = backend["chunks"].get(key)?.meshes.find((mesh) => mesh instanceof StudMesh);
        if (!(row instanceof StudMesh)) return null;
        const index = (row.studBasisAndColorIndex.array[0] ?? 0) & 0xffff;
        return backend["studBases"].columns
          .subarray(index * 12, index * 12 + 12)
          .some((v) => v !== 0);
      });
    const waiting = studsShown();
    backend.settleMissingMesh(0);
    const settled = studsShown();
    expect({ waiting, settled }).toEqual({
      waiting: [false, false, false, false],
      settled: [true, true, true, true],
    });
  });

  it("keeps a laid part's studs when its area moves to a tier whose far mesh isn't in, since its detailed mesh is drawn there", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    backend.setFarStuds([studPrimitive()]);
    backend.forceTier("near");
    backend.setChunk(7, {
      ...chunkWithStuds(0, UPRIGHT),
      studOwners: Uint32Array.of((STUD_OF_UNOWNED_PART | 0) >>> 0),
    });
    const studShown = () => {
      const row = backend["chunks"].get(7)?.meshes.find((mesh) => mesh instanceof StudMesh);
      if (!(row instanceof StudMesh)) return null;
      const index = (row.studBasisAndColorIndex.array[0] ?? 0) & 0xffff;
      return backend["studBases"].columns
        .subarray(index * 12, index * 12 + 12)
        .some((v) => v !== 0);
    };
    const near = studShown();
    backend.forceTier("far");
    const far = studShown();
    backend.forceTier("near");
    const back = studShown();
    expect({ near, far, back }).toEqual({ near: true, far: true, back: true });
  });

  it("forgets an emptied stand-in batch, so a later mesh arrival no longer reaches it", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    backend.expectMesh(0);
    backend.plan.setSprite(0, blueSprite());
    backend.plan.setPlacements(0, { ...placements(0, 0, 0), owner: Uint32Array.of(1) });
    backend.setChunk(0, { ...chunkWithStuds(0, []), owners: Uint32Array.of(1) });
    backend.plan.prepareStandIns();
    const plan = backend.plan;
    const indexed = {
      owners: plan["ownerStandIns"].size,
      parts: plan["partStandIns"].has(0),
    };
    plan.deletePlacements(0);
    backend.deleteChunk(0);
    plan.prepareStandIns();
    backend.settleMissingMesh(0);
    const after = {
      owners: plan["ownerStandIns"].size,
      parts: plan["partStandIns"].has(0),
      reached: plan["waitingBatches"].length,
    };
    expect({ indexed, after }).toEqual({
      indexed: { owners: 1, parts: true },
      after: { owners: 0, parts: false, reached: 0 },
    });
  });

  it("stands in a laid part's glyph until that part's mesh arrives", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    backend.expectMesh(0);
    backend.plan.setPartLines(0, laidTrackLines());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), new Float32Array(0));
    backend.setChunk(chunkKey(2, -3), chunkWithStuds(0, []));
    const shown = () =>
      backend.plan.standIns.children.flatMap((batch) =>
        batch.children.filter((child): child is Mesh => child instanceof Mesh && child.visible),
      ).length;
    const waiting = backend.plan.prepareStandIns() && shown() > 0;
    backend.setPartMeshes([
      {
        index: 0,
        level: "detailed",
        part: {
          ...trackPart(),
          mesh: {
            positions: Float32Array.of(0, 0, 0, 20, 0, 0, 0, 0, 20),
            normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
            groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
          },
        },
      },
    ]);
    const after = backend.plan.prepareStandIns() || shown() > 0;
    expect({ waiting, after }).toEqual({ waiting: true, after: false });
  });

  it("keeps a waiting laid part's stand-in when an import brings a new colour", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    backend.expectMesh(0);
    backend.plan.setPartLines(0, laidTrackLines());
    backend.plan.setPartGlyph(0, laidGlyphSprite(), new Float32Array(0));
    backend.setChunk(chunkKey(0, 0), chunkWithStuds(0, []));
    const before = backend.plan.prepareStandIns();
    const { ldrawColors } = palette();
    backend.setColors(
      plasticColors(
        Uint8Array.of(0xc9, 0x1a, 0x09, 0x00, 0x55, 0xbf, 0x12, 0x34, 0x56),
        Uint8Array.of(255, 255, 255),
      ),
      ldrawColors,
    );
    backend.setChunk(chunkKey(1, 0), trainModel());
    const after = backend.plan.prepareStandIns();
    expect({ before, after }).toEqual({ before: true, after: true });
  });

  it("keeps a waiting model's arrived parts hidden behind its glyph until its last part settles, masking the same glyph buffers in place", () => {
    const backend = backendWithPalette();
    backend["renderer"] = {} as unknown as WebGPURenderer;
    const wagon = { ...trackPart(), id: "wagon" };
    backend.addParts([wagon]);
    backend.expectMesh(0);
    backend.expectMesh(2);
    backend.plan.setSprite(0, blueSprite());
    backend.plan.setPlacements(0, {
      ...placements(0, 0, 0),
      owner: Uint32Array.of(1),
      partStarts: Uint32Array.of(0, 2),
      parts: Uint32Array.of(0, 2),
    });
    backend.setChunk(0, {
      originX: 0,
      originZ: 0,
      count: 2,
      partIndex: Uint16Array.of(0, 2),
      colorIndex: Uint16Array.of(0, 0),
      matrices: Float32Array.from([...UPRIGHT, ...UPRIGHT]),
      owners: Uint32Array.of(1, 1),
      studs: chunkWithStuds(0, []).studs,
    });
    const standIns = () =>
      backend.plan.standIns.children.flatMap((batch) =>
        batch.children.filter((child): child is Mesh => child instanceof Mesh && child.visible),
      );
    const drawnParts = () => {
      let drawn = 0;
      for (const row of backend["chunks"].get(0)?.meshes ?? []) {
        if (!(row instanceof InstancedMesh)) continue;
        for (let i = 0; i < row.count; i++) {
          const m = row.instanceMatrix.array;
          if (m.subarray(i * 16, i * 16 + 12).some((v) => v !== 0)) drawn++;
        }
      }
      return drawn;
    };
    const mesh = {
      positions: Float32Array.of(0, 0, 0, 20, 0, 0, 0, 0, 20),
      normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
      groups: [{ ldrawColor: INHERIT_COLOR, indices: Uint32Array.of(0, 1, 2) }],
    };
    backend.plan.prepareStandIns();
    const waiting = standIns().length;
    const glyphGeometry = standIns()[0]?.geometry;
    backend.setPartMeshes([{ index: 0, level: "detailed", part: { ...trackPart(), mesh } }]);
    backend.plan.prepareStandIns();
    const halfArrived = {
      standIns: standIns().length,
      drawnParts: drawnParts(),
      sameGlyph: standIns()[0]?.geometry === glyphGeometry,
    };
    const record = backend["chunks"].get(0);
    if (record) record.needsRebuild = true;
    backend.settleMissingMesh(2);
    const stillWaiting = backend.plan.prepareStandIns();
    backend.plan.prepareStandIns();

    expect({
      waiting,
      halfArrived,
      stillWaiting,
      after: standIns().length,
      drawn: drawnParts(),
    }).toEqual({
      waiting: 1,
      halfArrived: { standIns: 1, drawnParts: 0, sameGlyph: true },
      stillWaiting: false,
      after: 0,
      drawn: 1,
    });
  });
});
