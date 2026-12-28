import { CHUNK_LDU } from "@brr/math";
import {
  Matrix4,
  StandardDrawingPipeline,
  Vector3,
  type Object3D,
  type OrthographicCamera,
  type Scene,
  type WebGPURenderer,
} from "three/webgpu";
import { afterEach, expect, it, vi } from "vitest";
import { PERSPECTIVE_VIEW } from "../scene-backend.ts";
import { ChunkCullingPipeline } from "./chunk-culling.ts";
import { countedBackend } from "./counting-gpu.test-support.ts";
import { frameStats } from "./drawn-frame.test-support.ts";
import { edgeIdOf } from "./edge-ids.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import { RowsInView } from "./rows-in-view.ts";
import { StudMesh } from "./stud-mesh.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";
import {
  APART_LDU,
  HALF_VIEW_LDU,
  LOOK,
  NO_CLIPPING,
  NO_FRUSTUM_ARRAY,
  PATH,
  chunkAt,
  field,
  heavyPart,
  lookDownAt,
  overhead,
  town,
} from "./wide-town.test-support.ts";

const SETTLING_VIEWS = 6;
const NEAR_EDGE_LDU = 230;
const MOST_SPARE_SHARE = 1.5;

const placed = new Matrix4();
const at = new Vector3();

function instancesOf(object: Object3D): ReadonlyArray<string> {
  const names: string[] = [];
  const name = (kind: string, look: number) => {
    at.applyMatrix4(object.matrixWorld);
    names.push(`${kind} ${Math.round(at.x)} ${Math.round(at.z)} ${look}`);
  };
  if (object instanceof ColorIndexedMesh) {
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, placed);
      at.setFromMatrixPosition(placed);
      name("part", object.instanceColorIndex.getX(i));
    }
  } else if (object instanceof StudMesh) {
    for (let i = 0; i < object.geometry.instanceCount; i++) {
      at.fromBufferAttribute(object.studTranslations, i);
      name("stud", object.studBasisAndColorIndex.getX(i));
    }
  }
  return names;
}

interface Viewer {
  readonly camera: OrthographicCamera;
  readonly objects: () => ReadonlyArray<Object3D>;
  readonly drawn: () => ReadonlyArray<string>;
  readonly settled: () => ReadonlyArray<string>;
}

function viewer(backend: ThreeSceneBackend, pipeline: StandardDrawingPipeline): Viewer {
  const camera = overhead();
  if (pipeline instanceof ChunkCullingPipeline) pipeline.drawOnlyInView(new RowsInView(camera));
  return viewerThrough(camera, backend, pipeline);
}

function viewerThrough(
  camera: OrthographicCamera,
  backend: ThreeSceneBackend,
  pipeline: StandardDrawingPipeline,
): Viewer {
  const scene: Scene = backend["scene"];
  pipeline.renderer = { sortObjects: false } as unknown as WebGPURenderer;
  const objects = () => {
    const pushed: Object3D[] = [];
    const list = { push: (object: Object3D) => pushed.push(object), pushLight: () => undefined };
    scene.updateMatrixWorld();
    pipeline.begin(camera, NO_FRUSTUM_ARRAY);
    pipeline.project(scene, camera, 0, list, NO_CLIPPING);
    return pushed;
  };
  const drawn = () => objects().flatMap(instancesOf).toSorted();
  return {
    camera,
    objects,
    drawn,
    settled: () => {
      for (let view = 0; view < SETTLING_VIEWS; view++) objects();
      return drawn();
    },
  };
}

function culledTo(backend: ThreeSceneBackend): Viewer {
  return viewer(backend, new ChunkCullingPipeline(backend["drawnParts"]));
}

function pastEdge(instance: string, x: number, z: number): number {
  const [, atX, atZ] = instance.split(" ").map(Number);
  return Math.max(Math.abs((atX ?? 0) - x), Math.abs((atZ ?? 0) - z)) - HALF_VIEW_LDU;
}

function onScreen(names: ReadonlyArray<string>, x: number, z: number): ReadonlyArray<string> {
  return names.filter((name) => pastEdge(name, x, z) < 0);
}

it("draws every part and stud on screen in its own place and colour, and few that are off screen, as the view pans over chunks its edges cross", () => {
  const backend = town([chunkAt(0, field()), chunkAt(CHUNK_LDU, field(1))]);
  const whole = viewer(backend, new StandardDrawingPipeline());
  const culled = culledTo(backend);

  const views = PATH.map(({ x, z }) => {
    lookDownAt(whole.camera, x, z);
    lookDownAt(culled.camera, x, z);
    const all = whole.drawn();
    const settled = new Set(culled.settled());
    return {
      missing: all.filter((name) => pastEdge(name, x, z) < 0 && !settled.has(name)),
      invented: [...settled].filter((name) => !all.includes(name)),
      tooMany:
        settled.size >
        MOST_SPARE_SHARE * all.filter((name) => pastEdge(name, x, z) < NEAR_EDGE_LDU).length,
    };
  });

  expect(views).toEqual(PATH.map(() => ({ missing: [], invented: [], tooMany: false })));
});

it("draws nothing missing in any frame of a pan, though it settles only a few rows in each", () => {
  const backend = town([chunkAt(0, field()), chunkAt(CHUNK_LDU, field(1))]);
  const whole = viewer(backend, new StandardDrawingPipeline());
  const culled = culledTo(backend);

  const missing = PATH.flatMap(({ x, z }) => {
    lookDownAt(whole.camera, x, z);
    lookDownAt(culled.camera, x, z);
    const drawn = new Set(culled.drawn());
    return whole.drawn().filter((name) => pastEdge(name, x, z) < 0 && !drawn.has(name));
  });

  expect(missing).toEqual([]);
});

it("draws every part and stud on screen of a long model turned and moved on the track", () => {
  const backend = town([]);
  backend.setVehicle(1, chunkAt(0, field()));
  backend.setVehiclePose(1, 300, 8, 200, 0.7);
  const whole = viewer(backend, new StandardDrawingPipeline());
  const culled = culledTo(backend);

  const views = PATH.map(({ x, z }) => {
    lookDownAt(whole.camera, x, z);
    lookDownAt(culled.camera, x, z);
    const all = whole.drawn();
    const settled = culled.settled();
    return {
      missing: onScreen(all, x, z).filter((name) => !settled.includes(name)),
      leftOut: all.length - settled.length,
    };
  });

  expect({
    missing: views.flatMap(({ missing }) => missing),
    leavesSomeOut: views.some(({ leftOut }) => leftOut > 0),
  }).toEqual({ missing: [], leavesSomeOut: true });
});

it("draws an edited chunk's new parts and colours in the first view after the edit", () => {
  const backend = town([chunkAt(0, field())]);
  const culled = culledTo(backend);
  lookDownAt(culled.camera, 0, 100);
  culled.settled();
  const moved = field(2).map((spot) => ({ ...spot, x: spot.x + 10 }));

  backend.setChunk(1, chunkAt(0, moved));

  const expected = viewer(town([chunkAt(0, moved)]), new StandardDrawingPipeline());
  lookDownAt(expected.camera, 0, 100);
  expect(onScreen(culled.drawn(), 0, 100)).toEqual(onScreen(expected.drawn(), 0, 100));
});

it("draws every part and stud on screen of a chunk that grows from a few parts to many and shrinks again", () => {
  const sizes = [2, 12, 3, 9, 1].map((deep) => field(deep, undefined, deep));
  const backend = town([chunkAt(0, field())]);
  const culled = culledTo(backend);
  lookDownAt(culled.camera, 0, 100);

  const views = sizes.map((spots) => {
    backend.setChunk(1, chunkAt(0, spots));
    const expected = viewer(town([chunkAt(0, spots)]), new StandardDrawingPipeline());
    lookDownAt(expected.camera, 0, 100);
    const all = onScreen(expected.drawn(), 0, 100);
    return {
      atOnce: onScreen(culled.drawn(), 0, 100),
      settled: onScreen(culled.settled(), 0, 100),
      all,
    };
  });

  expect(views.map(({ atOnce, settled }) => ({ atOnce, settled }))).toEqual(
    views.map(({ all }) => ({ atOnce: all, settled: all })),
  );
});

it("has the sun draw every part of a row, whatever the view shows of it", () => {
  const backend = town([chunkAt(0, field())]);
  const pipeline = new ChunkCullingPipeline(backend["drawnParts"]);
  const view = viewer(backend, pipeline);
  lookDownAt(view.camera, 0, 100);
  const inView = view.settled();
  const sun = viewerThrough(overhead(), backend, pipeline);
  lookDownAt(sun.camera, 0, 100);

  expect({ inView: inView.length < field().length, sun: sun.drawn().length }).toEqual({
    inView: true,
    sun: 2 * field().length,
  });
});

it("draws a row whole when leaving out what is off screen would save too few triangles to be worth a copy", () => {
  const few = field(0, 8, 1);
  const backend = town([chunkAt(0, few)]);
  const culled = culledTo(backend);
  lookDownAt(culled.camera, 0, 0);

  expect(culled.settled()).toHaveLength(2 * few.length);
});

it("draws nothing of a row whose parts are all off screen, though the chunk around them crosses the view", () => {
  const corners = [0, CHUNK_LDU - APART_LDU].flatMap((x) =>
    [0, CHUNK_LDU - APART_LDU].map((z) => ({ x, z, color: 0 })),
  );
  const culled = culledTo(town([chunkAt(0, corners)]));
  lookDownAt(culled.camera, CHUNK_LDU / 2, CHUNK_LDU / 2);

  expect(culled.drawn()).toEqual([]);
});

function copied(objects: ReadonlyArray<Object3D>): number {
  return objects.reduce((sum, object) => {
    if (object instanceof ColorIndexedMesh) return sum + object.instanceMatrix.version;
    return object instanceof StudMesh ? sum + object.studTranslations.version : sum;
  }, 0);
}

it("copies again at most once for every 40 LDU the view pans, however closely the parts stand", () => {
  const close = Array.from({ length: 60 }, (_, i) => ({ x: i * 10, z: 100, color: 0 }));
  const culled = culledTo(town([chunkAt(0, close)]));
  lookDownAt(culled.camera, 160, 100);
  culled.settled();
  const before = copied(culled.objects());
  for (let x = 160; x <= 240; x++) {
    lookDownAt(culled.camera, x, 100);
    culled.objects();
  }

  const copies = copied(culled.objects()) - before;
  expect({ copiedAgain: copies > 0, atMostTwicePerRow: copies <= 4 }).toEqual({
    copiedAgain: true,
    atMostTwicePerRow: true,
  });
});

it("spreads copying the rows a jump of the view changes over the views after it", () => {
  const chunks = Array.from({ length: 12 }, () => chunkAt(0, field(0, 16, 16)));
  const culled = culledTo(town(chunks));
  lookDownAt(culled.camera, 0, 0);
  culled.settled();
  const before = copied(culled.objects());
  lookDownAt(culled.camera, 200, 200);

  const inFirst = copied(culled.objects()) - before;
  const inBoth = copied(culled.objects()) - before;

  expect({ inFirst, inBoth }).toEqual({ inFirst: 16, inBoth: 24 });
});

it("leaves out as much of a row edited many times as of a new one", () => {
  const backend = town([chunkAt(0, field())]);
  const culled = culledTo(backend);
  lookDownAt(culled.camera, 0, 100);
  const asNew = culled.settled().length;

  for (let edit = 1; edit <= 5; edit++) {
    backend.setChunk(1, chunkAt(0, field(edit)));
    culled.objects();
  }

  expect({ asNew: asNew < 2 * field().length, edited: culled.settled().length }).toEqual({
    asNew: true,
    edited: asNew,
  });
});

it("leaves out what a closer view no longer shows", () => {
  const culled = culledTo(town([chunkAt(0, field())]));
  lookDownAt(culled.camera, 0, 100);
  const wide = culled.settled().length;
  culled.camera.zoom = 4;
  culled.camera.updateProjectionMatrix();

  expect(culled.drawn().length).toBeLessThan(wide);
});

const MOST_COPIES = 256;
const ROWS_IN_A_CROWD = MOST_COPIES + 4;
const VIEWS_A_COPY_IS_KEPT = 120;

function crowdOfRows(): ThreeSceneBackend {
  const backend = new ThreeSceneBackend();
  const parts = Array.from({ length: ROWS_IN_A_CROWD }, (_, i) => heavyPart(`${i}`, 1_200));
  backend.setPalette({ ...LOOK, detailed: { ...LOOK.detailed, parts } });
  const pair = [0, CHUNK_LDU - APART_LDU];
  [0, 2 * CHUNK_LDU].forEach((originX, i) => {
    const spots = parts.flatMap(() => pair.map((x) => ({ x, z: 0, color: 0 })));
    const chunk = chunkAt(originX, spots);
    backend.setChunk(i + 1, {
      ...chunk,
      partIndex: Uint16Array.from(spots, (_, spot) => Math.floor(spot / 2)),
      studs: { ...chunk.studs, count: 0 },
    });
  });
  return backend;
}

it("keeps no more copies than its limit, and gives those of the rows left behind to the rows now in view", () => {
  const culled = culledTo(crowdOfRows());
  const drawnAfter = (x: number, views: number) => {
    lookDownAt(culled.camera, x, 0);
    for (let view = 0; view < views; view++) culled.objects();
    return culled.drawn().length;
  };

  expect({
    first: drawnAfter(0, MOST_COPIES),
    justMoved: drawnAfter(2 * CHUNK_LDU, 1),
    laterOn: drawnAfter(2 * CHUNK_LDU, VIEWS_A_COPY_IS_KEPT + MOST_COPIES),
  }).toEqual({
    first: ROWS_IN_A_CROWD + 4,
    justMoved: 2 * ROWS_IN_A_CROWD,
    laterOn: ROWS_IN_A_CROWD + 4,
  });
});

it("frees a copy's buffers with the rows it was copied from", () => {
  const backend = town([chunkAt(0, field())]);
  const culled = culledTo(backend);
  lookDownAt(culled.camera, 0, 100);
  culled.settled();
  const freed: string[] = [];
  const rows = new Set<Object3D>();
  backend["scene"].traverse((object) => rows.add(object));
  for (const object of culled.objects().filter((drawn) => !rows.has(drawn))) {
    if (object instanceof ColorIndexedMesh) {
      object.instanceMatrix.addEventListener("dispose", () => freed.push("parts"));
    }
    if (object instanceof StudMesh) {
      object.studTranslations.addEventListener("dispose", () => freed.push("studs"));
    }
  }

  backend.deleteChunk(1);
  backend.releaseRetiredRows();

  expect(freed.toSorted()).toEqual(["parts", "studs"]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("draws the copies with the shaders and pipelines the whole rows already use", async () => {
  const { backend, taken } = await countedBackend({
    plastic: true,
    gtao: false,
    outlines: true,
    bevel: true,
    shadows: false,
    oit: false,
  });
  backend.setPalette(LOOK);
  backend.setChunk(1, chunkAt(0, field()));
  const show = (x: number, y: number, z: number) => {
    backend.setView(Float64Array.of(x, y, z + 1, x, 0, z, PERSPECTIVE_VIEW));
    taken();
    const stats = frameStats();
    backend.renderFrame(stats);
    const { shaderModules, pipelines, draws } = taken();
    return { built: { shaderModules, pipelines, draws }, triangles: stats.triangles };
  };
  const middle = CHUNK_LDU / 2;
  show(middle, 2_000, middle);
  const whole = show(middle, 2_000, middle);
  const close = [show(-100, 400, 100), show(-101, 400, 100)];

  expect(close.map(({ built }) => built)).toEqual([whole.built, whole.built]);
  expect(close.map(({ triangles }) => triangles < whole.triangles)).toEqual([true, true]);
});

const PRINT_COLOR = 4;
const CLEAR_COLOR = 47;

function printedTown(): ThreeSceneBackend {
  const body = heavyPart("printed");
  const [group] = body.mesh.groups;
  if (!group) throw new Error("the printed part has no body");
  const printed = {
    ...body,
    mesh: {
      ...body.mesh,
      groups: [
        group,
        { ldrawColor: CLEAR_COLOR, indices: group.indices.slice(0, 3) },
        { ldrawColor: PRINT_COLOR, indices: group.indices.slice(0, 3) },
      ],
    },
  };
  const backend = new ThreeSceneBackend();
  backend.setPalette({
    ...LOOK,
    detailed: { ...LOOK.detailed, parts: [printed] },
    ldrawColors: new Map([
      [PRINT_COLOR, { srgb: 0xc80000, alpha: 255 }],
      [CLEAR_COLOR, { srgb: 0xc80000, alpha: 128 }],
    ]),
  });
  backend.setChunk(1, chunkAt(0, field()));
  return backend;
}

function numberedParts(objects: ReadonlyArray<Object3D>): ReadonlyArray<string> {
  return objects
    .filter((object) => object instanceof ColorIndexedMesh)
    .flatMap((row) =>
      instancesOf(row).map((name, instance) => `${edgeIdOf(row)} ${instance} ${name}`),
    )
    .toSorted();
}

it("keeps a printed part's body and print numbered alike, so no outline is drawn around the print", () => {
  const backend = printedTown();
  const whole = viewer(backend, new StandardDrawingPipeline());
  const culled = culledTo(backend);
  lookDownAt(whole.camera, 0, 100);
  lookDownAt(culled.camera, 0, 100);
  culled.settled();

  expect(numberedParts(culled.objects())).toEqual(numberedParts(whole.objects()));
});
