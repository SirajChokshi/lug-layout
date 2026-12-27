import {
  BufferGeometry,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  Scene,
  StandardDrawingPipeline,
} from "three/webgpu";
import { expect, it } from "vitest";
import { ChunkGroup } from "./chunk-culling.ts";
import { DrawnParts } from "./drawn-parts.ts";
import { packEdgeId } from "./edge-ids.ts";
import { StudBatches } from "./stud-batches.ts";
import { StudBasisTable } from "./stud-basis-table.ts";
import { StudMesh, studGeometry } from "./stud-mesh.ts";

function contents(meshes: ReadonlyArray<StudMesh>) {
  return meshes.flatMap((mesh) => {
    const g = mesh.geometry;
    const t = g.getAttribute("studTranslations");
    const c = g.getAttribute("studBasisAndColorIndex");
    const edges = g.hasAttribute("studEdgeId") ? g.getAttribute("studEdgeId") : null;
    return Array.from({ length: g.instanceCount }, (_, i) => ({
      position: [
        t.getX(i) + (mesh.matrixWorld.elements[12] ?? 0),
        t.getY(i) + (mesh.matrixWorld.elements[13] ?? 0),
        t.getZ(i) + (mesh.matrixWorld.elements[14] ?? 0),
      ],
      color: c.getX(i),
      edge: edges ? edges.getX(i) : null,
    }));
  });
}

it("draws visible stud rows together and follows changes to their data and positions", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const primitive = new BufferGeometry();
  primitive.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  primitive.setAttribute("normal", new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  primitive.setIndex([0, 1, 2]);
  const material = new MeshStandardNodeMaterial();
  const combinedMaterial = new MeshStandardNodeMaterial();
  const table = new StudBasisTable();

  const rows = [0, 640, 1280].map((x, index) => {
    const translations = new InstancedBufferAttribute(
      new Float32Array([10, 20, 30, 30, 20, 30]),
      3,
    );
    const colors = new InstancedBufferAttribute(new Uint32Array([index + 1, index + 11]), 1);
    const mesh = new StudMesh(
      studGeometry(primitive, translations, colors),
      material,
      translations,
      colors,
      table,
    );
    const chunk = new ChunkGroup();
    chunk.matrixWorld.makeTranslation(x, 0, 0);
    chunk.add(mesh);
    mesh.matrixWorld.copy(chunk.matrixWorld);
    mesh.userData.edgeId = packEdgeId(index, 0);
    scene.add(chunk);
    return mesh;
  });

  const pipeline = new StandardDrawingPipeline();
  new StudBatches(
    scene,
    camera,
    (source) => (source === material ? combinedMaterial : undefined),
    new DrawnParts(camera, scene, () => false),
  ).attach(pipeline);

  const draw = (visible: ReadonlyArray<StudMesh>): StudMesh[] => {
    const opaque = visible.map((mesh) => ({
      id: mesh.id,
      object: mesh,
      geometry: mesh.geometry,
      material: mesh.material,
      groupOrder: 0,
      renderOrder: 0,
      z: 0,
      group: null,
      clippingContext: null,
    }));
    pipeline.finishRenderList({ scene, camera, opaque, finish() {} });
    return opaque.map((item) => item.object);
  };

  const first = draw(rows);
  expect(first).toHaveLength(1);
  expect(first[0]?.material).toBe(combinedMaterial);
  expect(contents(first)).toEqual([
    { position: [10, 20, 30], color: 1, edge: 2048 },
    { position: [30, 20, 30], color: 11, edge: 2049 },
    { position: [650, 20, 30], color: 2, edge: 4096 },
    { position: [670, 20, 30], color: 12, edge: 4097 },
    { position: [1290, 20, 30], color: 3, edge: 6144 },
    { position: [1310, 20, 30], color: 13, edge: 6145 },
  ]);

  const [a, b, c] = rows;
  if (!a || !b || !c) throw new Error("missing stud rows");
  a.studBasisAndColorIndex.array[0] = 99;
  a.studBasisAndColorIndex.needsUpdate = true;
  c.matrixWorld.makeTranslation(640, 0, 0);
  const changed = draw([c, a]);
  expect(changed).toHaveLength(1);
  expect(contents(changed)).toEqual([
    { position: [650, 20, 30], color: 3, edge: 6144 },
    { position: [670, 20, 30], color: 13, edge: 6145 },
    { position: [10, 20, 30], color: 99, edge: 2048 },
    { position: [30, 20, 30], color: 11, edge: 2049 },
  ]);
  expect(draw([b])).toEqual([b]);
});
