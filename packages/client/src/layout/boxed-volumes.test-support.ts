import { ModelConnectors, SnapMating, SnapShapes, type CellVolumes } from "@brr/domain";
import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { SearchBody } from "../connect/body-index.ts";
import { FrozenTechnic } from "../connect/frozen-technic.ts";
import { partBoxes } from "../connect/part-boxes.ts";
import { StudSolids } from "../connect/stud-solids.ts";
import { layoutKernelForTests } from "./layout-module.test-support.ts";

const tableKernel = await layoutKernelForTests();

const NO_INSTANCES = { count: 0, partIndex: [], matrices: new Float64Array(0) };

export const BARE_MATING = new SnapMating(new SnapShapes());

export function bareBody(volumes: CellVolumes): SearchBody {
  const boxes = partBoxes([], tableKernel);
  return {
    volumes,
    boxes,
    technic: FrozenTechnic.ofParts([], NO_INSTANCES, boxes),
    studs: StudSolids.of({
      kernel: tableKernel,
      instances: NO_INSTANCES,
      parts: [],
      tables: [],
      primitiveBoxes: [],
      model: ModelConnectors.fromParts([], NO_INSTANCES, {
        kernel: tableKernel,
        shapes: BARE_MATING.shapes,
      }),
    }),
  };
}

export function cellVolumes(boxes: ReadonlyArray<number>): CellVolumes {
  const byCell = new Map<string, Array<readonly [number, ReadonlyArray<number>]>>();
  for (let b = 0; b < boxes.length / 6; b++) {
    const [x0 = 0, y0 = 0, z0 = 0, x1 = 0, y1 = 0, z1 = 0] = boxes.slice(b * 6, b * 6 + 6);
    for (let i = Math.floor(x0 / STUD_LDU); i < Math.ceil(x1 / STUD_LDU); i++) {
      for (let j = Math.floor(z0 / STUD_LDU); j < Math.ceil(z1 / STUD_LDU); j++) {
        const left = i * STUD_LDU;
        const near = j * STUD_LDU;
        const box = [
          Math.max(x0, left) - left,
          Math.max(z0, near) - near,
          Math.min(x1, left + STUD_LDU) - left,
          Math.min(z1, near + STUD_LDU) - near,
          y0,
          y1,
        ].map((ldu) => ldu * SIXTEENTHS_PER_LDU);
        const key = `${i},${j}`;
        byCell.set(key, [...(byCell.get(key) ?? []), [b, box]]);
      }
    }
  }
  const cells = [...byCell.entries()].map(([key, parts]) => {
    const [i = 0, j = 0] = key.split(",").map(Number);
    return { i, j, parts };
  });
  const start = [0];
  for (const { parts } of cells) start.push((start.at(-1) ?? 0) + parts.length);
  const all = cells.flatMap(({ parts }) => parts);
  return {
    count: cells.length,
    cellX: Int32Array.from(cells, ({ i }) => i),
    cellZ: Int32Array.from(cells, ({ j }) => j),
    bottomLdu: Int32Array.from(cells, ({ parts }) =>
      Math.min(...parts.map(([, box]) => Math.floor((box[4] ?? 0) / SIXTEENTHS_PER_LDU))),
    ),
    topLdu: Int32Array.from(cells, ({ parts }) =>
      Math.max(...parts.map(([, box]) => Math.ceil((box[5] ?? 0) / SIXTEENTHS_PER_LDU))),
    ),
    partsAt: Int32Array.from(cells, (_, c) => c),
    parts: {
      start: Int32Array.from(start),
      instance: Uint32Array.from(all, ([b]) => b),
      cellBox: Int16Array.from(all.flatMap(([, box]) => box.slice(0, 4))),
      heightBox: Int32Array.from(all.flatMap(([, box]) => box.slice(4))),
    },
    turn: 0,
    sixteenthsUp: 0,
  };
}
