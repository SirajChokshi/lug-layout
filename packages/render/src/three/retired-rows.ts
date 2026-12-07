import type { MeshPage } from "./mesh-page.ts";
import type { ColorIndexedMesh } from "./plastic-materials.ts";
import { StudMesh } from "./stud-mesh.ts";

const MESH_KIND_VALUES = 4;
const MIRRORED_VALUES = 2;
const LOOK_SLOT_VALUES = 256;
const GEOMETRY_INDEX_VALUES = 65_536;

type RowMesh = ColorIndexedMesh | StudMesh;

export function rowIdentityOf(meshes: MeshPage, row: number): number {
  const shape = meshes.shape[row] ?? 0;
  const geometryIndex = meshes.geometryIndex[row] ?? 0;
  const lookSlot = meshes.lookSlot[row] ?? 0;
  const mirrored = meshes.mirrored[row] ?? 0;
  const kind = meshes.kind[row] ?? 0;
  return (
    (((shape * GEOMETRY_INDEX_VALUES + geometryIndex) * LOOK_SLOT_VALUES + lookSlot) *
      MIRRORED_VALUES +
      mirrored) *
      MESH_KIND_VALUES +
    kind
  );
}

function pushTo<T>(stacks: Map<number, T[]>, identity: number, mesh: T): void {
  const stack = stacks.get(identity);
  if (stack) stack.push(mesh);
  else stacks.set(identity, [mesh]);
}

export class RetiredRows {
  private readonly parts = new Map<number, ColorIndexedMesh[]>();
  private readonly studs = new Map<number, StudMesh[]>();
  private held = 0;
  private readonly disposeStack = (stack: RowMesh[]): void => {
    for (let i = 0; i < stack.length; i++) stack[i]?.dispose();
    stack.length = 0;
  };

  retire(identity: number, mesh: RowMesh): void {
    if (mesh instanceof StudMesh) pushTo(this.studs, identity, mesh);
    else pushTo(this.parts, identity, mesh);
    this.held++;
  }

  takePart(identity: number): ColorIndexedMesh | undefined {
    const mesh = this.parts.get(identity)?.pop();
    if (!mesh) return undefined;
    this.held--;
    mesh.instanceMatrix.dispose();
    mesh.instanceColorIndex.dispose();
    mesh.instanceColor?.dispose();
    return mesh;
  }

  takeStud(identity: number): StudMesh | undefined {
    const mesh = this.studs.get(identity)?.pop();
    if (!mesh) return undefined;
    this.held--;
    mesh.studTranslations.dispose();
    mesh.studBasisAndColorIndex.dispose();
    return mesh;
  }

  disposeUnused(): void {
    if (this.held === 0) return;
    this.parts.forEach(this.disposeStack);
    this.studs.forEach(this.disposeStack);
    this.held = 0;
  }

  disposeAll(): void {
    this.disposeUnused();
    this.parts.clear();
    this.studs.clear();
  }
}
