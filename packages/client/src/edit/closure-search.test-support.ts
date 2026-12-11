import {
  KernelClearClosure,
  type ClosureKernel,
  type LayoutKernel,
  type ResumableClearClosure,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { layoutKernelOf } from "../layout/layout-module.test-support.ts";

export async function layoutKernel(): Promise<LayoutKernel> {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

export async function searchingClosures(
  kernel: ClosureKernel | null = null,
): Promise<ResumableClearClosure> {
  const search = new KernelClearClosure(kernel ?? (await layoutKernel()));
  return {
    prepare: (clearance, studlessTops) => search.prepare(clearance, studlessTops, 1),
    begin: (...closure) => {
      const job = search.begin(...closure);
      return { advance: () => job.advance(1), drop: () => job.drop() };
    },
  };
}

export function settledClosures(kernel: ClosureKernel): ResumableClearClosure {
  const search = new KernelClearClosure(kernel);
  return {
    prepare: (clearance, studlessTops) =>
      search.prepare(clearance, studlessTops, Number.MAX_SAFE_INTEGER),
    begin: (...closure) => {
      const job = search.begin(...closure);
      return { advance: () => job.advance(Number.MAX_SAFE_INTEGER), drop: () => job.drop() };
    },
  };
}
