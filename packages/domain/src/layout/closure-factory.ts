import type { ClosureKernel } from "../layout-kernel.ts";
import type { ResumableClearClosure } from "../track/closure.ts";
import { KernelClearClosure } from "../track/kernel-clear-closure.ts";

export function resumableClearClosure(kernel: ClosureKernel): ResumableClearClosure {
  return new KernelClearClosure(kernel);
}
