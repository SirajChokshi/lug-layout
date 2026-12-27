import { SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import {
  AXIS_POS_Y,
  ConnectorTable,
  GENDER_MALE,
  SOURCE_SHADOW,
  STATUS_VERIFIED,
} from "./connector-table.ts";
import { SnapMating } from "./mating.ts";
import { ModelConnectors } from "./model-connectors.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { CAP_ROOT, SECTION_ROUND, SnapShapes } from "./snap-shapes.ts";

const shapes = new SnapShapes();
const kernel = freshLayoutKernel();
const mating = new SnapMating(kernel.bindShapes(shapes));
const STUD = shapes.intern(CAP_ROOT, false, [SECTION_ROUND], [6], [4]);
const IDENTITY = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);

export function studs(count: number): ModelConnectors {
  const origins = Array.from({ length: count }, (_, k) => [k * STUD_LDU, 0, 0]).flat();
  return ModelConnectors.fromParts(
    [
      new ConnectorTable(
        new Uint16Array(count).fill(STUD),
        new Uint8Array(count).fill(GENDER_MALE),
        new Uint8Array(count).fill(SOURCE_SHADOW),
        new Uint8Array(count).fill(STATUS_VERIFIED),
        Int32Array.from(origins, (ldu) => ldu * SIXTEENTHS_PER_LDU),
        new Int8Array(count).fill(AXIS_POS_Y),
        new Float64Array(count * 3),
        new Uint16Array(count),
        new Float64Array(count * 3),
        [],
      ),
    ],
    { count: 1, partIndex: [0], matrices: IDENTITY },
    { kernel, shapes: mating.shapes },
  );
}
