import type { ClosureKernel } from "../layout-kernel.ts";
import { KernelClearClosure } from "../track/kernel-clear-closure.ts";

export function resumableClearClosure(kernel: ClosureKernel): KernelClearClosure {
  return new KernelClearClosure(kernel);
}
