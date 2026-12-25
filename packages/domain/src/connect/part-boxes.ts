import { LayoutKernel, MODEL_BOXES, type ModelJobResult } from "../layout-kernel.ts";
import { SIXTEENTHS_PER_LDU } from "@brr/math";

export const PART_BOX_INTS = 6;
export interface PartBoxes {
  readonly boxes: Int32Array;
}

export function partBoxes(
  measured: ArrayLike<number>,
  kernel: LayoutKernel | ModelJobResult | null,
): PartBoxes {
  const count = Math.floor(measured.length / PART_BOX_INTS);
  if (count === 0) return { boxes: new Int32Array(0) };
  if (kernel === null) throw new Error("a model's part boxes need the layout module");
  if (!(kernel instanceof LayoutKernel)) {
    return { boxes: Int32Array.from(kernel.out, (word) => word | 0) };
  }
  const length = count * PART_BOX_INTS;
  const { floats } = kernel.modelStage(1, length);
  for (let k = 0; k < length; k++) floats[k] = measured[k] ?? 0;
  kernel.modelCall(MODEL_BOXES, count);
  return { boxes: kernel.modelResult() };
}

export function boxesInLdu(boxes: PartBoxes): Float64Array {
  const ldu = new Float64Array(boxes.boxes.length);
  for (let k = 0; k < ldu.length; k++) ldu[k] = (boxes.boxes[k] ?? 0) / SIXTEENTHS_PER_LDU;
  return ldu;
}
