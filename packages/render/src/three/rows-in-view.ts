import type {
  BufferAttribute,
  BufferGeometry,
  Camera,
  Frustum,
  Mesh,
  Object3D,
} from "three/webgpu";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import { copyOfRow, type RowCopy } from "./row-copy.ts";
import {
  IN_VIEW,
  MOST_CELLS,
  NOT_MEASURED,
  OUTSIDE,
  ViewPlanes,
  RowCells,
  measureParts,
  measureStuds,
  type RowInView,
} from "./row-cells.ts";
import { StudMesh } from "./stud-mesh.ts";

const CORNERS = 3;
const FEWEST_TRIANGLES_SAVED = 1_000;
const MOST_SPARE_SHARE = 1.5;
const MOST_COPIES = 256;
const MOST_COPIES_MADE_PER_VIEW = 4;
const MOST_INSTANCES_READ_PER_VIEW = 4_096;
const VIEWS_KEPT = 120;
const NOTHING_HELD = new Uint8Array(MOST_CELLS);

type Row = ColorIndexedMesh | StudMesh;

class ReadBuffer {
  private buffer: BufferAttribute | null = null;
  private version = 0;

  isStill(buffer: BufferAttribute | null): boolean {
    return this.buffer === buffer && (buffer === null || buffer.version === this.version);
  }

  read(buffer: BufferAttribute | null): boolean {
    const same = this.buffer === buffer;
    this.buffer = buffer;
    this.version = buffer?.version ?? 0;
    return same;
  }
}

function countOf(row: Row): number {
  return row instanceof StudMesh ? row.geometry.instanceCount : row.count;
}

function trianglesOf(row: Row, instances: number): number {
  return (instances * (row.geometry.index?.count ?? 0)) / CORNERS;
}

class SeenRow implements RowInView {
  readonly cells = new RowCells();
  hasCells = false;
  copy: RowCopy | null = null;
  held = NOTHING_HELD;
  copied = 0;
  copyIsCurrent = false;
  usedInView = 0;
  private geometry: BufferGeometry | null = null;
  private count = 0;
  private readonly places = new ReadBuffer();
  private readonly looks = new ReadBuffer();
  private readonly colors = new ReadBuffer();

  constructor(
    readonly row: Row,
    private readonly copies: SeenRow[],
  ) {}

  get isMeasured(): boolean {
    const { row, places, looks, colors } = this;
    if (this.geometry !== row.geometry || this.count !== countOf(row)) return false;
    if (row instanceof StudMesh) {
      return places.isStill(row.studTranslations) && looks.isStill(row.studBasisAndColorIndex);
    }
    return (
      places.isStill(row.instanceMatrix) &&
      looks.isStill(row.instanceColorIndex) &&
      colors.isStill(row.instanceColor)
    );
  }

  measure(): void {
    const { row, cells } = this;
    const instances = row instanceof StudMesh ? measureStuds(row) : measureParts(row);
    this.hasCells = instances !== NOT_MEASURED;
    if (this.hasCells) cells.holdMeasured(instances);
    this.copyIsCurrent = false;
    this.geometry = row.geometry;
    this.count = countOf(row);
    if (!this.readBuffers()) this.dropCopy();
  }

  startCopy(): void {
    this.copy = copyOfRow(this.row);
    this.held = new Uint8Array(MOST_CELLS);
    this.copies.push(this);
  }

  fill(seen: Uint8Array): void {
    const { cells, copy, held } = this;
    if (!copy) return;
    for (let cell = 0; cell < cells.cells; cell++) held[cell] = seen[cell] === OUTSIDE ? 0 : 1;
    this.copied = copy.fill(cells, held);
    this.copyIsCurrent = true;
  }

  meshInView(view: number): Mesh | null {
    const { copy, row } = this;
    if (!copy) return null;
    this.usedInView = view;
    const { mesh } = copy;
    mesh.material = row.material;
    mesh.parent = row.parent;
    mesh.matrixWorld = row.matrixWorld;
    mesh.receiveShadow = row.receiveShadow;
    mesh.renderOrder = row.renderOrder;
    mesh.userData = row.userData;
    return mesh;
  }

  dropCopy(): void {
    if (!this.copy) return;
    this.copy.dispose();
    this.copy = null;
    this.copyIsCurrent = false;
    this.held = NOTHING_HELD;
    const { copies } = this;
    const last = copies.pop();
    const at = copies.indexOf(this);
    if (last && at >= 0) copies[at] = last;
  }

  dispose(): void {
    this.dropCopy();
    this.row.inView = null;
  }

  private readBuffers(): boolean {
    const { row, places, looks, colors } = this;
    if (row instanceof StudMesh) {
      const same = places.read(row.studTranslations);
      return looks.read(row.studBasisAndColorIndex) && same;
    }
    const samePlaces = places.read(row.instanceMatrix);
    const sameLooks = looks.read(row.instanceColorIndex);
    return colors.read(row.instanceColor) && samePlaces && sameLooks;
  }
}

function isOpaqueRow(object: Object3D): object is Row {
  if (object instanceof StudMesh) return !object.material.transparent;
  return object instanceof ColorIndexedMesh && object.transparentOrder === null;
}

export class RowsInView {
  private readonly planes = new ViewPlanes();
  private readonly seen = new Uint8Array(MOST_CELLS);
  private readonly copies: SeenRow[] = [];
  private view = 0;
  private instancesRead = 0;
  private copiesMade = 0;
  private isFull = false;

  constructor(readonly camera: Camera) {}

  begin(frustum: Frustum): void {
    this.view++;
    this.instancesRead = 0;
    this.copiesMade = 0;
    this.isFull = false;
    this.planes.aim(frustum);
  }

  shown(object: Object3D): Object3D | null {
    if (!isOpaqueRow(object)) return object;
    const { planes, seen } = this;
    planes.placeIn(object.matrixWorld);
    const row = this.seenRow(object);
    if (!this.measured(row)) return object;
    const { cells, held } = row;
    if (!planes.look(cells, seen)) return null;
    let holdsView = row.copyIsCurrent;
    let inView = 0;
    let nearby = 0;
    for (let cell = 0; cell < cells.cells; cell++) {
      const state = seen[cell];
      if (state === OUTSIDE) continue;
      const size = cells.sizes[cell] ?? 0;
      nearby += size;
      if (state !== IN_VIEW) continue;
      inView += size;
      if (held[cell] === 0) holdsView = false;
    }
    if (inView === 0) return null;
    if (object instanceof ColorIndexedMesh && object.sharesEdgeId) return object;
    if (!holdsView || row.copied > nearby * MOST_SPARE_SHARE) {
      const saved = trianglesOf(object, cells.instances - nearby);
      if (saved >= FEWEST_TRIANGLES_SAVED && this.mayFill(row)) {
        row.fill(seen);
        holdsView = true;
      }
    }
    return holdsView ? row.meshInView(this.view) : object;
  }

  private seenRow(row: Row): SeenRow {
    const { inView } = row;
    if (inView instanceof SeenRow) return inView;
    const made = new SeenRow(row, this.copies);
    row.inView = made;
    return made;
  }

  private measured(row: SeenRow): boolean {
    if (!row.isMeasured) {
      if (!this.mayRead) return false;
      this.instancesRead += countOf(row.row);
      row.measure();
    }
    return row.hasCells;
  }

  private get mayRead(): boolean {
    return this.instancesRead < MOST_INSTANCES_READ_PER_VIEW;
  }

  private mayFill(row: SeenRow): boolean {
    if (!this.mayRead || (!row.copy && !this.makeCopy(row))) return false;
    this.instancesRead += row.cells.instances;
    return true;
  }

  private makeCopy(row: SeenRow): boolean {
    if (this.isFull || this.copiesMade === MOST_COPIES_MADE_PER_VIEW) return false;
    if (this.copies.length === MOST_COPIES && !this.dropUnused()) {
      this.isFull = true;
      return false;
    }
    this.copiesMade++;
    row.startCopy();
    return true;
  }

  private dropUnused(): boolean {
    let oldest: SeenRow | null = null;
    for (let i = 0; i < this.copies.length; i++) {
      const row = this.copies[i];
      if (row && (!oldest || row.usedInView < oldest.usedInView)) oldest = row;
    }
    if (!oldest || oldest.usedInView > this.view - VIEWS_KEPT) return false;
    oldest.dropCopy();
    return true;
  }
}
