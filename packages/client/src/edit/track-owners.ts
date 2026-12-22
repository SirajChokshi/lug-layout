import type { WorldBox } from "@brr/render";

const UNOWNED = -1;
const SHARED_GROUND = 0.5;

function groundArea(box: WorldBox): number {
  return Math.max(0, box.maxX - box.minX) * Math.max(0, box.maxZ - box.minZ);
}

export function sharesGround(a: WorldBox, b: WorldBox): boolean {
  const overlap =
    Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) *
    Math.max(0, Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ));
  const smaller = Math.min(groundArea(a), groundArea(b));
  const stacked = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return (
    smaller > 0 &&
    stacked > 0 &&
    overlap / smaller > SHARED_GROUND &&
    (holdsCentre(a, b) || holdsCentre(b, a))
  );
}

function holdsCentre(box: WorldBox, other: WorldBox): boolean {
  const x = (other.minX + other.maxX) / 2;
  const z = (other.minZ + other.maxZ) / 2;
  return x > box.minX && x < box.maxX && z > box.minZ && z < box.maxZ;
}
const FIRST_CAPACITY = 16;

export class TrackOwners {
  private size = 0;
  private owners = new Int32Array(FIRST_CAPACITY).fill(UNOWNED);

  owner(at: number): number | null {
    if (at < 0 || at >= this.size) return null;
    const owner = this.owners[at] ?? UNOWNED;
    return owner === UNOWNED ? null : owner;
  }

  insert(at: number, owner: number | undefined): void {
    if (this.size === this.owners.length) {
      const grown = new Int32Array(this.owners.length * 2).fill(UNOWNED);
      grown.set(this.owners);
      this.owners = grown;
    }
    this.owners.copyWithin(at + 1, at, this.size);
    this.size++;
    this.owners[at] = owner ?? UNOWNED;
  }

  remove(at: number): void {
    this.owners.copyWithin(at, at + 1, this.size);
    this.size--;
  }
}
