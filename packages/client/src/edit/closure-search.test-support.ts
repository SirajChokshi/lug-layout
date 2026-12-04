import { KernelClearClosure, type ResumableClearClosure } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { layoutKernelOf } from "../layout/layout-kernel-instance.ts";

export async function searchingClosures(): Promise<ResumableClearClosure> {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const search = new KernelClearClosure(kernel);
  return {
    prepare: (clearance, studlessTops) => search.prepare(clearance, studlessTops, 1),
    begin: (...closure) => {
      const job = search.begin(...closure);
      return { advance: () => job.advance(1), drop: () => job.drop() };
    },
  };
}
