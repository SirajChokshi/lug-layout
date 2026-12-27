import {
  BufferGeometry,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  Scene,
  StandardDrawingPipeline,
} from "three/webgpu";
import { ChunkGroup } from "../src/three/chunk-culling.ts";
import { DrawnParts } from "../src/three/drawn-parts.ts";
import { StudBatches } from "../src/three/stud-batches.ts";
import { StudBasisTable } from "../src/three/stud-basis-table.ts";
import { StudMesh, studGeometry } from "../src/three/stud-mesh.ts";
import { probe } from "./probe.bench.ts";

const ROWS = 200;
const STUDS = 250;

const scene = new Scene();
const camera = new PerspectiveCamera();
const primitive = new BufferGeometry();
primitive.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
primitive.setAttribute("normal", new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
primitive.setIndex([0, 1, 2]);
const material = new MeshStandardNodeMaterial();
const combined = new MeshStandardNodeMaterial();
const table = new StudBasisTable();

const items = Array.from({ length: ROWS }, (_, row) => {
  const translations = new InstancedBufferAttribute(new Float32Array(STUDS * 3), 3);
  const colors = new InstancedBufferAttribute(new Uint32Array(STUDS), 1);
  const mesh = new StudMesh(
    studGeometry(primitive, translations, colors),
    material,
    translations,
    colors,
    table,
  );
  const chunk = new ChunkGroup();
  chunk.matrixWorld.makeTranslation(row * 640, 0, 0);
  chunk.add(mesh);
  mesh.matrixWorld.copy(chunk.matrixWorld);
  return {
    id: mesh.id,
    object: mesh,
    geometry: mesh.geometry,
    material,
    groupOrder: 0,
    renderOrder: 0,
    z: 0,
    group: null,
    clippingContext: null,
  };
});

const opaque = [...items];
const list = { scene, camera, opaque, finish() {} };
const pipeline = new StandardDrawingPipeline();
new StudBatches(scene, camera, () => combined, new DrawnParts(camera, scene, () => false)).attach(
  pipeline,
);

const saved = items.map((item) => ({ ...item }));

function restore(count: number): void {
  for (let i = 0; i < count; i++) {
    const item = items[i];
    const original = saved[i];
    if (item && original) {
      item.id = original.id;
      item.object = original.object;
      item.geometry = original.geometry;
      item.material = original.material;
      opaque[i] = item;
    }
  }
  opaque.length = count;
}

function cached(): void {
  restore(ROWS);
  pipeline.finishRenderList(list);
}

function changing(index: number): void {
  restore(index % 2 === 0 ? ROWS : ROWS - 1);
  pipeline.finishRenderList(list);
}

const rows = [
  await probe("200 unchanged stud rows", {}, cached),
  await probe("200 stud rows, visibility changing", { warmupCalls: 10 }, changing),
];
process.stdout.write(
  ["| case | µs/frame | GCs | heap growth B/frame |", "|---|---|---|---|", ...rows, ""].join("\n"),
);
