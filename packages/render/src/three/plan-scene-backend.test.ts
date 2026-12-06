import { plasticColors } from "../palette-colors.test-support.ts";
import { INHERIT_COLOR, type PartAsset, type StudPrimitiveAsset } from "@brr/catalog";
import { CHUNK_LDU } from "@brr/math";
import type { PlanGlyph } from "@brr/schema/bundle";
import {
  Color,
  LineBasicNodeMaterial,
  LineSegments,
  Mesh,
  SRGBColorSpace,
  type InstancedBufferGeometry,
} from "three/webgpu";
import { describe, expect, it } from "vitest";
import { PLAN_POSE_FLOATS, type PlanInstances, type PlanPartLines } from "../plan-scene.ts";
import { GROUND_CENTRELINE_SRGB, trackLevelTone, trackRampFootTone } from "../plan-track-levels.ts";
import type { ChunkInstances, PartPalette, WorldBox } from "../scene-backend.ts";
import { DisposeWatch, drawState, renderablesUnder } from "./dispose-watch.test-support.ts";
import { DECK_EDGE_OUTWARD } from "./plan-decks.ts";
import { PLAN_LDU_PER_PX, PLAN_SCALE_FLOATS, PLAN_STUD_PITCH_PX } from "./plan-scale.ts";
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
const ON_ITS_SIDE = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0];
const BATCH_LDU = 8 * CHUNK_LDU;
const REBUILDS = 5;
const LOW_DECK_LDU = 16;
const HIGH_DECK_LDU = 64;
const DECK_MID_LDU = 4;
const DECK_TOP_LDU = 8;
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
  return scale;
}

function glyph(colors: ReadonlyArray<number>, pixels: ReadonlyArray<[number, number]>): PlanGlyph {
  return {
    pixelsPerStud: 8,
    samplesPerPixelSide: 4,
    originX: -1,
    originZ: 0,
    width: pixels.length,
    depth: 1,
    colors: Uint32Array.from(colors),
    coverage: Uint8Array.from(pixels, ([covered]) => covered),
    colorIndex: Uint16Array.from(pixels, ([, index]) => index),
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

function trackPart(): PartAsset {
  return {
    id: "track",
    title: "track",
    role: "track",
    boundsMin: [-20, 0, -20],
    boundsMax: [20, 8, 20],
    producedColor: undefined,
    producedColors: undefined,
    mesh: { positions: new Float32Array(0), normals: new Float32Array(0), groups: [] },
    studPrimitiveIndex: new Uint8Array(0),
    studColors: new Uint16Array(0),
    studMatrices: new Float32Array(0),
    technic: null,
    rolling: null,
    topSurface: null,
    outline: null,
  };
}

function palette(): PartPalette {
  return {
    detailed: { parts: [trackPart()], studPrimitives: [studPrimitive()] },
    colors: plasticColors(Uint8Array.of(0xc9, 0x1a, 0x09), Uint8Array.of(255)),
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
  return { originX, originZ, count: 1, sprite: Uint32Array.of(sprite), pose };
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
      to[s * 4 + 3],
    ]),
  };
}

function premultiplied(srgb: number, alpha: number): ReadonlyArray<number> {
  const color = new Color().setHex(srgb, SRGBColorSpace);
  return [color.r, color.g, color.b, 1].map((channel) => Math.round(channel * alpha * 255));
}

describe("the plan scene", () => {
  it("writes a glyph's pixels into the atlas with colour 16 in the placement's colour and coverage as premultiplied alpha, whenever the palette arrives", () => {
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
      shiftZ: 0,
    });
    backend.setPalette(palette());
    backend.plan.prepare(planScale(1, 1));
    const page = backend.plan["atlas"].pages[0];
    const slot = backend.plan["slots"][0];
    if (!page || !slot) throw new Error("the glyph has no atlas slot");
    const texels = Array.from({ length: 4 }, (_, column) => {
      const at = (slot.texelY * 4096 + slot.texelX + column) * 4;
      return Array.from(page.data.subarray(at, at + 4));
    });

    expect({ texels, box: [slot.minX, slot.minZ, slot.maxX, slot.maxZ] }).toEqual({
      texels: [
        premultiplied(RED_SRGB, 1),
        premultiplied(BLUE_SRGB, 0.5),
        [0, 0, 0, 0],
        premultiplied(CLEAR_BLUE_SRGB, CLEAR_ALPHA / 255),
      ],
      box: [-2.5, 0, 7.5, 2.5],
    });
  });

  it("draws every placement in an 8 × 8 chunk area with one sprite draw, and drops the area once it's empty", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, {
      glyph: glyph([BLUE], [[SAMPLES, 0]]),
      inheritedColor: RED,
      shiftX: 0,
      shiftZ: 0,
    });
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
      drawn: [8, 1],
      afterDelete: 0,
    });
  });

  it("dots only the studs that stand upright, at their tops, once studs are big enough to see", () => {
    const backend = backendWithPalette();
    const upright = [...UPRIGHT];
    upright[3] = 30;
    upright[7] = 8;
    upright[11] = 50;
    backend.setChunk(3, chunkWithStuds(CHUNK_LDU, [...upright, ...ON_ITS_SIDE]));
    backend.plan.prepare(planScale(1, 1));
    const hiddenWhileSmall = meshesOf(backend).map((mesh) => mesh.visible);
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const [dots] = meshesOf(backend);
    const geometry = dots?.geometry as InstancedBufferGeometry | undefined;

    expect({
      hiddenWhileSmall,
      shown: dots?.visible,
      count: geometry?.instanceCount,
      centre: Array.from(geometry?.getAttribute("dotCentre").array ?? []),
    }).toEqual({
      hiddenWhileSmall: [false],
      shown: true,
      count: 1,
      centre: [CHUNK_LDU + 30, 8 + STUD_TOP_LDU, 50, STUD_RADIUS_LDU],
    });
  });

  it("draws every edge marker as one instanced draw, at its box's top in its kind's colour, however far the plan is zoomed out", () => {
    const backend = backendWithPalette();
    backend.setMarkers([
      { box: markerBox(0), kind: "joined" },
      { box: markerBox(20), kind: "open" },
      { box: markerBox(40), kind: "flush" },
      { box: markerBox(60), kind: "mismatch" },
    ]);
    const [overlays] = backend.plan.root.children;
    const [markers] = overlays?.children ?? [];
    backend.plan.prepare(planScale(1, 1));
    const shownWhileSmall = markers?.visible;
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const meshes = markers?.children ?? [];
    const geometry = (meshes[0] as Mesh | undefined)?.geometry as InstancedBufferGeometry;
    const colors = Array.from(geometry.getAttribute("markerColor").array);
    const kindColors = [0x1fbf4a, 0xffb000, 0x2f7fe0, 0xe0202a].flatMap((srgb) => [
      ...new Color(srgb).toArray(),
      3,
    ]);

    expect({
      shownWhileSmall,
      shown: markers?.visible,
      draws: meshes.length,
      count: geometry.instanceCount,
      colors,
    }).toEqual({
      shownWhileSmall: true,
      shown: true,
      draws: 1,
      count: 4,
      colors: Array.from(Float32Array.from(kindColors)),
    });
  });

  it("lets the renderer release every sprite, dot and line draw an area's rebuilds drop, and leaves another area, and the materials both draw with, drawing", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, {
      glyph: glyph([BLUE], [[SAMPLES, 0]]),
      inheritedColor: RED,
      shiftX: 0,
      shiftZ: 0,
    });
    backend.plan.setPartLines(0, {
      topY: 8,
      bottomY: 0,
      outline: Float32Array.of(0, 0, 20, 0),
      centre: new Float32Array(0),
      deck: new Float32Array(0),
      deckEdges: new Float32Array(0),
    });
    const upright = [...UPRIGHT];
    upright[7] = 8;
    backend.plan.setPlacements(100, placements(BATCH_LDU, 0, 0));
    backend.setChunk(101, chunkWithStuds(BATCH_LDU, upright));
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const otherArea = renderablesUnder(backend.plan.root);
    const otherDrawn = drawState(otherArea);
    const watch = new DisposeWatch();
    watch.watch(otherArea);

    for (let rebuild = 0; rebuild < REBUILDS; rebuild++) {
      backend.plan.setPlacements(1, placements(rebuild * STUD_RADIUS_LDU, 0, 0));
      backend.setChunk(2, chunkWithStuds(0, upright));
      backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
      watch.watch(renderablesUnder(backend.plan.root));
    }
    backend.plan.deletePlacements(1);
    backend.deleteChunk(2);
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const live = renderablesUnder(backend.plan.root);
    const dropped = watch.dropped(live);

    expect({
      droppedUndisposed: dropped.kept,
      otherArea: drawState(otherArea),
      otherAreaDisposed: watch.disposedAmong(otherArea),
    }).toEqual({ droppedUndisposed: 0, otherArea: otherDrawn, otherAreaDisposed: [] });
    expect(dropped.disposed).toBeGreaterThan(0);
  });

  it("outlines a part with plan lines wherever a chunk places it, in the part's own pose", () => {
    const backend = backendWithPalette();
    backend.plan.setPartLines(0, {
      topY: 8,
      bottomY: 0,
      outline: Float32Array.of(0, 0, 20, 0),
      centre: new Float32Array(0),
      deck: new Float32Array(0),
      deckEdges: new Float32Array(0),
    });
    const quarterTurn = [0, 0, 1, 100, 0, 1, 0, 0, -1, 0, 0, 200];
    backend.setChunk(5, { ...chunkWithStuds(0, []), matrices: Float32Array.from(quarterTurn) });
    backend.plan.prepare(planScale(1, 1));
    const [outline] = meshesOf(backend);

    expect(Array.from(outline?.geometry.getAttribute("position").array ?? [])).toEqual([
      100, 8, 200, 100, 8, 180,
    ]);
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
        [0, LOW_DECK_LDU + DECK_TOP_LDU, 105, 20, 105, DECK_EDGE_OUTWARD],
        [20, LOW_DECK_LDU + DECK_TOP_LDU, 95, 0, 95, DECK_EDGE_OUTWARD],
        [0, HIGH_DECK_LDU + DECK_TOP_LDU, 205, 20, 205, DECK_EDGE_OUTWARD],
        [20, HIGH_DECK_LDU + DECK_TOP_LDU, 195, 0, 195, DECK_EDGE_OUTWARD],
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

  it("marks each support under raised track with a box and its diagonals, at the height of the deck it carries, once outlines show", () => {
    const backend = backendWithPalette();
    const minX = CHUNK_LDU + 20;
    backend.plan.setTrackSupports(Float64Array.of(minX, 40, minX + 40, 120, HIGH_DECK_LDU));
    const supports = backend.plan.root.children[1];
    backend.plan.prepare(planScale(1, 1));
    const hiddenWhileSmall = supports?.visible;
    backend.plan.prepare(planScale(ZOOMED_IN_PX, 1));
    const [halo] = (supports?.children ?? []) as Mesh[];
    const geometry = halo?.geometry as InstancedBufferGeometry | undefined;
    const from = Array.from(geometry?.getAttribute("deckFrom").array ?? []);
    const to = Array.from(geometry?.getAttribute("deckTo").array ?? []);
    const strokes = Array.from({ length: geometry?.instanceCount ?? 0 }, (_, s) => [
      from[s * 4],
      from[s * 4 + 2],
      to[s * 4],
      to[s * 4 + 2],
      from[s * 4 + 1],
    ]);

    expect({
      hiddenWhileSmall,
      shown: supports?.visible,
      draws: supports?.children.length,
      anchoredAt: supports?.position.x,
      strokes,
    }).toEqual({
      hiddenWhileSmall: false,
      shown: true,
      draws: 2,
      anchoredAt: CHUNK_LDU,
      strokes: [
        [20, 40, 60, 40, HIGH_DECK_LDU],
        [60, 40, 60, 120, HIGH_DECK_LDU],
        [60, 120, 20, 120, HIGH_DECK_LDU],
        [20, 120, 20, 40, HIGH_DECK_LDU],
        [20, 40, 60, 120, HIGH_DECK_LDU],
        [20, 120, 60, 40, HIGH_DECK_LDU],
      ],
    });
  });
  it("draws a moved ghost from glyphs only once every member has one, and shows none while any is missing so the 3D ghost alone stands in", () => {
    const backend = backendWithPalette();
    backend.plan.setSprite(0, {
      glyph: glyph([BLUE], [[SAMPLES, 0]]),
      inheritedColor: RED,
      shiftX: 0,
      shiftZ: 0,
    });
    const ghost = chunkWithStuds(0, []);
    const drawnWith = (sprites: ReadonlyArray<number>) => {
      backend.plan.holdGlyphs(ghost, {
        sprites: sprites.map((sprite, at) => ({ sprite, x: at * 40, z: 0, rot: 0 })),
        parts: null,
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
});
