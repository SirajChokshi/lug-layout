import {
  Box3,
  Color,
  Group,
  InstancedBufferGeometry,
  Matrix3,
  Mesh,
  PerspectiveCamera,
  Scene,
  Vector3,
  type Camera,
} from "three/webgpu";
import { expect, it } from "vitest";
import type { TrackEndKind, TrackEndMarker } from "../scene-backend.ts";
import { bitwiseEqual, slotBuffer, slotRecord } from "./overlay-slots.test-support.ts";
import { TRACK_END_HEAD_SHAPES, TrackEndArrows, type TrackEndScale } from "./track-end-arrows.ts";

const POST = TRACK_END_HEAD_SHAPES.length;
const KINDS: ReadonlyArray<TrackEndKind> = ["open", "target", "joinable", "gap"];
const ownSize: TrackEndScale = (_marker, out) => {
  out[0] = 1;
};
const SCALE_STEP = 0.37;
const SCALE_STEPS = 7;
const scaleByX = (xLdu: number): number => 1 + (Math.abs(xLdu) % SCALE_STEPS) * SCALE_STEP;
const scaledByX: TrackEndScale = ({ xLdu }, out) => {
  out[0] = scaleByX(xLdu);
};
const ARROW_COLORS_SRGB: Readonly<Record<TrackEndKind, number>> = {
  open: 0xffb000,
  gap: 0xe0202a,
  target: 0x1fbf4a,
  joinable: 0x1d63c9,
};

function marker(
  xLdu: number,
  zLdu: number,
  headingRadians: number,
  kind: TrackEndKind = "open",
  yLdu = 16,
): TrackEndMarker {
  return { xLdu, yLdu, zLdu, headingRadians, kind, widthLdu: null };
}

function withMarkers(
  arrows: TrackEndArrows,
  markers: ReadonlyArray<TrackEndMarker>,
  originX = 0,
  originZ = 0,
): TrackEndArrows {
  arrows.set(markers, originX, originZ);
  return arrows;
}

function arrowMesh(arrows: TrackEndArrows): Mesh {
  const mesh = arrows.group.children[0];
  if (!(mesh instanceof Mesh)) throw new Error("no arrow mesh");
  return mesh;
}

function drawn(arrows: TrackEndArrows, camera: Camera): InstancedBufferGeometry {
  const mesh = arrowMesh(arrows);
  const { geometry, material } = mesh;
  if (Array.isArray(material) || !(geometry instanceof InstancedBufferGeometry)) {
    throw new Error("the arrow mesh draws one instanced geometry with one material");
  }
  mesh.onBeforeRender(
    null as unknown as Parameters<Mesh["onBeforeRender"]>[0],
    new Scene(),
    camera,
    geometry,
    material,
    new Group(),
  );
  return geometry;
}

function cameraLookingDownZ(x = 0, z = 0): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1.5, 20, 100_000);
  camera.position.set(x, 50, z + 1000);
  camera.lookAt(x, 50, z);
  camera.updateMatrixWorld();
  return camera;
}

function cameraLookingAwayFromZ(): PerspectiveCamera {
  const camera = new PerspectiveCamera(40, 1.5, 20, 100_000);
  camera.position.set(0, 50, 1000);
  camera.lookAt(0, 50, 2000);
  camera.updateMatrixWorld();
  return camera;
}

function slotNames(geometry: InstancedBufferGeometry): string[] {
  const part = geometry.getAttribute("slotPart");
  const x = geometry.getAttribute("slotWorld3");
  return Array.from({ length: geometry.instanceCount }, (_, slot) => {
    const name = part.getX(slot) === POST ? "post" : "head";
    return `${name} at x ${x.getX(slot)}`;
  });
}

function headSilhouette(arrows: TrackEndArrows): string {
  const geometry = drawn(arrows, cameraLookingDownZ());
  const slotPart = geometry.getAttribute("slotPart");
  const vertexPart = geometry.getAttribute("vertexPart");
  const position = geometry.getAttribute("position");
  const slots = Array.from({ length: geometry.instanceCount }, (_, slot) => slotPart.getX(slot));
  const head = slots.find((part) => part !== POST);
  const corners = new Set<string>();
  for (let v = 0; v < position.count; v++) {
    if (vertexPart.getX(v) !== head) continue;
    corners.add(`${Math.round(position.getX(v))},${Math.round(position.getZ(v))}`);
  }
  return [...corners].toSorted().join(" ");
}

function headFootprint(kind: TrackEndKind): { readonly along: number; readonly across: number } {
  const geometry = drawn(
    withMarkers(new TrackEndArrows(ownSize), [marker(0, 0, 0, kind)]),
    cameraLookingDownZ(),
  );
  const slotPart = geometry.getAttribute("slotPart");
  const vertexPart = geometry.getAttribute("vertexPart");
  const position = geometry.getAttribute("position");
  const head = Array.from({ length: geometry.instanceCount }, (_, slot) =>
    slotPart.getX(slot),
  ).find((part) => part !== POST);
  const footprint = new Box3();
  const at = new Vector3();
  for (let v = 0; v < position.count; v++) {
    if (vertexPart.getX(v) === head) footprint.expandByPoint(at.fromBufferAttribute(position, v));
  }
  return {
    along: footprint.max.x - footprint.min.x,
    across: footprint.max.z - footprint.min.z,
  };
}

const ARROW_SLOT_FLOATS = 29;

function posedLikeMeshesInGroups(arrow: TrackEndMarker, originX: number, originZ: number) {
  const scene = new Scene();
  const ends = new Group();
  ends.matrixAutoUpdate = false;
  scene.add(ends);
  const group = new Group();
  group.matrixAutoUpdate = false;
  group.position.set(arrow.xLdu - originX, arrow.yLdu, arrow.zLdu - originZ);
  group.rotation.set(0, -arrow.headingRadians, 0);
  group.scale.setScalar(scaleByX(arrow.xLdu));
  group.updateMatrix();
  const head = new Mesh();
  group.add(head);
  ends.add(group);
  scene.updateMatrixWorld();
  return {
    world: [...head.matrixWorld.elements].map(Math.fround),
    normal: [...new Matrix3().getNormalMatrix(head.matrixWorld).elements].map(Math.fround),
    color: [...new Color(ARROW_COLORS_SRGB[arrow.kind]).toArray()].map(Math.fround),
  };
}

it("draws each arrow's head and post as their own items, farthest first, so another arrow can fall between an arrow's head and its post, and leaves out arrows behind the camera", () => {
  const arrows = withMarkers(new TrackEndArrows(ownSize), [
    marker(0, 0, -Math.PI / 2),
    marker(40, -10, 0),
    marker(0, 2000, 0),
  ]);

  expect(slotNames(drawn(arrows, cameraLookingDownZ()))).toEqual([
    "head at x 0",
    "head at x 40",
    "post at x 40",
    "post at x 0",
  ]);
});

it("gives every item, after a rebase too, the world matrix, normal matrix and colour three gives a head mesh in a group posed and scaled at the marker, bit for bit", () => {
  const markers = [
    marker(0, 0, 0),
    marker(-1290, 655, Math.PI, "gap"),
    marker(9150, -12_800, (3 * Math.PI) / 2, "target"),
    marker(37, 41, 2 * Math.PI + 0.3),
    marker(640, -640, -Math.PI / 4, "gap", 96),
  ];
  const origins: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [8960, -12_800],
  ];
  const mismatches: string[] = [];
  for (const [originX, originZ] of origins) {
    for (const arrow of markers) {
      const arrows = withMarkers(new TrackEndArrows(scaledByX), [arrow], originX, originZ);
      const geometry = drawn(
        arrows,
        cameraLookingDownZ(arrow.xLdu - originX, arrow.zLdu - originZ),
      );
      const expected = posedLikeMeshesInGroups(arrow, originX, originZ);
      const records = [slotRecord(geometry, 0), slotRecord(geometry, 1)];
      const part = geometry.getAttribute("slotPart");
      const posts = [0, 1].filter((slot) => part.getX(slot) === POST).length;
      const same = records.every(
        (record) =>
          bitwiseEqual(record.world, expected.world) &&
          bitwiseEqual(record.normal, expected.normal) &&
          bitwiseEqual(record.color, expected.color),
      );
      if (geometry.instanceCount !== 2 || !same || posts !== 1) {
        mismatches.push(JSON.stringify({ arrow, originX, originZ, records, expected }));
      }
    }
  }

  expect(mismatches).toEqual([]);
});

it("draws an open end, the end being extended, an end it can join and a gap with four different head shapes seen from above, so they differ without colour", () => {
  const silhouettes = KINDS.map((kind) =>
    headSilhouette(withMarkers(new TrackEndArrows(ownSize), [marker(0, 0, 0, kind)])),
  );

  expect(silhouettes.every((silhouette) => silhouette.length > 0)).toBe(true);
  expect(new Set(silhouettes).size).toBe(KINDS.length);
});

it("draws the end a held piece or model joins at least as long and as wide as an open end, seen from above, so the joint is never the smaller cue", () => {
  const open = headFootprint("open");
  const target = headFootprint("target");

  expect(open.along * open.across).toBeGreaterThan(0);
  expect({
    asLong: target.along >= open.along,
    asWide: target.across >= open.across,
  }).toEqual({ asLong: true, asWide: true });
});

it("draws a dark rim around every track-end shape before its colour, from the same slots, so a pale arrow still reads on a pale floor", () => {
  const arrows = withMarkers(new TrackEndArrows(ownSize), [marker(0, 0, 0, "open")]);
  const [colour, rim] = arrows.group.children;
  if (!(colour instanceof Mesh) || !(rim instanceof Mesh)) throw new Error("no rim mesh");
  const geometry = drawn(arrows, cameraLookingDownZ());
  const position = geometry.getAttribute("position");
  const outward = geometry.getAttribute("vertexRim");
  const part = geometry.getAttribute("vertexPart");
  const parts = [...TRACK_END_HEAD_SHAPES.keys(), POST];
  const notEnclosed = parts.filter((shape) => {
    const shapeBox = new Box3();
    const rimBox = new Box3();
    const at = new Vector3();
    for (let v = 0; v < position.count; v++) {
      if (part.getX(v) !== shape) continue;
      at.fromBufferAttribute(position, v);
      shapeBox.expandByPoint(at);
      rimBox.expandByPoint(at.add(new Vector3().fromBufferAttribute(outward, v)));
    }
    const grew = [
      shapeBox.min.x - rimBox.min.x,
      shapeBox.min.y - rimBox.min.y,
      shapeBox.min.z - rimBox.min.z,
      rimBox.max.x - shapeBox.max.x,
      rimBox.max.y - shapeBox.max.y,
      rimBox.max.z - shapeBox.max.z,
    ];
    return shapeBox.isEmpty() || grew.some((side) => side <= 0);
  });

  expect({
    sharesSlots: rim.geometry === colour.geometry,
    drawnFirst: rim.renderOrder < colour.renderOrder,
    shown: rim.visible,
    notEnclosed,
  }).toEqual({ sharesSlots: true, drawnFirst: true, shown: true, notEnclosed: [] });
});

it("writes and uploads the slots a view draws, follows a rebase, a moved camera and more arrows than it had room for, and uploads nothing when no arrow is in view", () => {
  const arrows = new TrackEndArrows(ownSize);
  const versions: number[] = [];
  const draws: string[][] = [];
  const pendingUploads: Array<{
    ranges: Array<{ start: number; count: number }>;
    visibleFloats: number;
  }> = [];
  const draw = (camera: Camera): void => {
    const geometry = drawn(arrows, camera);
    const slots = slotBuffer(geometry, "slotPart");
    draws.push(slotNames(geometry));
    versions.push(slots.version);
    pendingUploads.push({
      ranges: slots.updateRanges.map(({ start, count }) => ({ start, count })),
      visibleFloats: geometry.instanceCount * ARROW_SLOT_FLOATS,
    });
    slots.clearUpdateRanges();
  };

  withMarkers(arrows, [marker(0, 0, 0), marker(100, -10, 0)]);
  draw(cameraLookingDownZ());
  arrows.place(640, 0);
  draw(cameraLookingDownZ(-640));
  draw(cameraLookingAwayFromZ());
  withMarkers(
    arrows,
    [marker(0, 0, 0), marker(100, -10, 0), marker(200, -20, 0), marker(300, 5, 0)],
    640,
  );
  draw(cameraLookingDownZ(-540));

  expect(draws).toEqual([
    ["head at x 100", "post at x 100", "head at x 0", "post at x 0"],
    ["head at x -540", "post at x -540", "head at x -640", "post at x -640"],
    [],
    [
      "head at x -440",
      "post at x -440",
      "head at x -540",
      "post at x -540",
      "head at x -640",
      "post at x -640",
      "head at x -340",
      "post at x -340",
    ],
  ]);
  expect({
    uploadedOnChange: (versions[1] ?? 0) > (versions[0] ?? 0),
    nothingInViewUploadsNothing: versions[2] === versions[1],
    grownBufferUploaded: (versions[3] ?? 0) > 0,
  }).toEqual({
    uploadedOnChange: true,
    nothingInViewUploadsNothing: true,
    grownBufferUploaded: true,
  });
  expect([pendingUploads[0], pendingUploads[1], pendingUploads[3]]).toEqual([
    { ranges: [{ start: 0, count: 4 * ARROW_SLOT_FLOATS }], visibleFloats: 4 * ARROW_SLOT_FLOATS },
    { ranges: [{ start: 0, count: 4 * ARROW_SLOT_FLOATS }], visibleFloats: 4 * ARROW_SLOT_FLOATS },
    { ranges: [{ start: 0, count: 8 * ARROW_SLOT_FLOATS }], visibleFloats: 8 * ARROW_SLOT_FLOATS },
  ]);
});

it("refuses markers with a hole before changing anything, and keeps placing and drawing the arrows it had", () => {
  const arrows = withMarkers(new TrackEndArrows(ownSize), [marker(0, 0, 0)]);
  const holed: TrackEndMarker[] = [marker(100, 0, 0)];
  holed.length = 2;

  expect(() => arrows.set(holed, 0, 0)).toThrow("track-end marker 1 is missing");
  arrows.place(640, 0);
  expect(slotNames(drawn(arrows, cameraLookingDownZ(-640)))).toEqual([
    "head at x -640",
    "post at x -640",
  ]);
});

it("draws every triangle of the marker shapes present, and only those, as shapes change and the buffer grows", () => {
  const arrows = new TrackEndArrows(ownSize);
  const names = [...TRACK_END_HEAD_SHAPES, "post"];
  const triangles = (kinds: ReadonlyArray<TrackEndKind>): Record<string, string[]> => {
    arrows.set(
      kinds.map((kind, i) => marker(i * 100, 0, 0, kind)),
      0,
      0,
    );
    const geometry = drawn(arrows, cameraLookingDownZ());
    const index = geometry.getIndex();
    const part = geometry.getAttribute("vertexPart");
    const position = geometry.getAttribute("position");
    const result: Record<string, string[]> = {};
    const count = Math.min(geometry.drawRange.count, index?.count ?? 0);
    for (let i = 0; i < count; i += 3) {
      const vertices = [0, 1, 2].map((j) => index?.getX(i + j) ?? 0);
      const name = names[part.getX(vertices[0] ?? 0)] ?? "";
      const corners = vertices.map((v) =>
        [position.getX(v), position.getY(v), position.getZ(v)].join(","),
      );
      (result[name] ??= []).push(corners.join(" "));
    }
    return result;
  };

  const all = triangles(["open", "target", "joinable", "gap"]);
  expect(Object.keys(all).toSorted()).toEqual(names.toSorted());
  const pick = (...shapes: string[]) =>
    Object.fromEntries(shapes.map((shape) => [shape, all[shape]]));

  expect(triangles(["open"])).toEqual(pick("arrow", "post"));
  expect(triangles(["open", "gap"])).toEqual(pick("arrow", "cross", "post"));
  expect(triangles(Array.from({ length: 10 }, (): TrackEndKind => "joinable"))).toEqual(
    pick("ring", "post"),
  );
  expect(triangles(["target"])).toEqual(pick("double-arrow", "post"));
  expect(triangles(["open", "target", "joinable", "gap"])).toEqual(all);
});
