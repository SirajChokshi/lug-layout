import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { CHUNK_LDU } from "@brr/math";
import { Frustum, Matrix4, Mesh, type Scene } from "three/webgpu";
import { expect, it } from "vitest";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import { RowsInView } from "./rows-in-view.ts";
import { StudMesh } from "./stud-mesh.ts";
import { PATH, chunkAt, field, lookDownAt, overhead, town } from "./wide-town.test-support.ts";

const LAPS_A_WINDOW = 6;
const WARM_WINDOWS = 8;
const WINDOWS = 5;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };

function moveParts(mesh: Mesh): void {
  if (mesh instanceof StudMesh) mesh.studTranslations.needsUpdate = true;
  else if (mesh instanceof ColorIndexedMesh) mesh.instanceMatrix.needsUpdate = true;
}

it.each([
  { rows: "the rows", edit: () => undefined },
  { rows: "rows edited before every view", edit: moveParts },
])(
  "copies what comes into view from $rows a panning view's edges cross without allocating a byte once warm",
  ({ edit }) => {
    const scene: Scene = town([chunkAt(0, field()), chunkAt(CHUNK_LDU, field(1))])["scene"];
    scene.updateMatrixWorld();
    const camera = overhead();
    const frustums = PATH.map(({ x, z }) => {
      lookDownAt(camera, x, z);
      const seen = new Matrix4().multiplyMatrices(
        camera.projectionMatrix,
        camera.matrixWorldInverse,
      );
      return new Frustum().setFromProjectionMatrix(seen, camera.coordinateSystem);
    });
    const meshes: Mesh[] = [];
    scene.traverse((object) => {
      if (object instanceof Mesh) meshes.push(object);
    });
    const rows = new RowsInView(camera);
    let step = 0;
    let replaced = 0;

    const windows = allocationWindows(
      () => {
        const frustum = frustums[step];
        step = step + 1 === frustums.length ? 0 : step + 1;
        if (!frustum) return;
        rows.begin(frustum);
        for (let i = 0; i < meshes.length; i++) {
          const mesh = meshes[i];
          if (!mesh) continue;
          edit(mesh);
          if (rows.shown(mesh) !== mesh) replaced++;
        }
      },
      { windowCalls: PATH.length * LAPS_A_WINDOW, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );

    expect({ windows, replacedSome: replaced > 0 }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING_ALLOCATED),
      replacedSome: true,
    });
  },
  240_000,
);
