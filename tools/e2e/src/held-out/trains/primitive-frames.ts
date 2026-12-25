import type { PrimitiveFrame } from "./part-readings.ts";
import {
  type PinnedLibrary,
  type Placement,
  type SubfileLine,
  subfileLines,
} from "./pinned-library.ts";

const ROOT: Placement = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const Y_UP = [1, -1, -1, 1] as const;
const COLUMNS = 4;
const DEEPEST = 64;

function placedIn(parent: Placement, child: Placement): Placement {
  const at = (row: number, column: number): number => {
    let value = 0;
    for (let k = 0; k < 3; k++) {
      value += (parent[row * COLUMNS + k] ?? 0) * (child[k * COLUMNS + column] ?? 0);
    }
    return column === 3 ? value + (parent[row * COLUMNS + column] ?? 0) : value;
  };
  return [0, 1, 2].flatMap((row) => [0, 1, 2, 3].map((column) => at(row, column)));
}

function frameAt(primitive: string, placement: Placement): PrimitiveFrame {
  const at = (row: number, column: number): number =>
    (Y_UP[row] ?? 1) * (Y_UP[column] ?? 1) * (placement[row * COLUMNS + column] ?? 0) + 0;
  return {
    primitive,
    origin: [at(0, 3), at(1, 3), at(2, 3)],
    columns: [
      [at(0, 0), at(1, 0), at(2, 0)],
      [at(0, 1), at(1, 1), at(2, 1)],
      [at(0, 2), at(1, 2), at(2, 2)],
    ],
  };
}

export class PrimitiveFrames {
  private readonly subfiles = new Map<string, ReadonlyArray<SubfileLine>>();

  constructor(
    private readonly library: PinnedLibrary,
    private readonly primitives: ReadonlySet<string>,
  ) {}

  async of(reference: string): Promise<ReadonlyArray<PrimitiveFrame> | null> {
    const path = await this.library.resolve(reference);
    if (path === null) return null;
    const frames: PrimitiveFrame[] = [];
    return (await this.walk(path, ROOT, 0, frames)) ? frames : null;
  }

  private async subfilesOf(path: string): Promise<ReadonlyArray<SubfileLine>> {
    const known = this.subfiles.get(path);
    if (known) return known;
    const placed = subfileLines((await this.library.text(path)) ?? "");
    this.subfiles.set(path, placed);
    return placed;
  }

  private async walk(
    path: string,
    frame: Placement,
    depth: number,
    frames: PrimitiveFrame[],
  ): Promise<boolean> {
    if (depth > DEEPEST) return false;
    for (const { reference, placement } of await this.subfilesOf(path)) {
      const placed = placedIn(frame, placement);
      if (this.primitives.has(reference)) {
        frames.push(frameAt(reference, placed));
        continue;
      }
      const child = await this.library.resolve(reference);
      if (child === null || !(await this.walk(child, placed, depth + 1, frames))) return false;
    }
    return true;
  }
}
