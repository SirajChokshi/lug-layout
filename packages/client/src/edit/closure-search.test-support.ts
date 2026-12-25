import { KernelClearClosure, type LayoutKernel, type ResumableClearClosure } from "@brr/domain";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

export async function searchingClosures(
  kernel: LayoutKernel | null = null,
): Promise<ResumableClearClosure> {
  const search = new KernelClearClosure(kernel ?? (await layoutKernelForTests()));
  return {
    prepare: (clearance, studlessTops) => search.prepare(clearance, studlessTops, 1),
    begin: (...closure) => {
      const job = search.begin(...closure);
      return { advance: () => job.advance(1), drop: () => job.drop() };
    },
  };
}

export function settledClosures(kernel: LayoutKernel): ResumableClearClosure {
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
