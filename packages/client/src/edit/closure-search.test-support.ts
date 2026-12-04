import { KernelClearClosure, type LayoutKernel, type ResumableClearClosure } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { layoutKernelOf } from "../layout/layout-kernel-instance.ts";

export async function layoutKernel(): Promise<LayoutKernel> {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

export async function searchingClosures(
  kernel: LayoutKernel | null = null,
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
