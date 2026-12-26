import { KernelClearClosure, type ClosureKernel, type ResumableClearClosure } from "@brr/domain";
import { layoutClosuresForTests } from "../layout/layout-module.test-support.ts";
import { withTopsMirror } from "./track-drawing.ts";

export async function searchingClosures(
  kernel: ClosureKernel | null = null,
): Promise<ResumableClearClosure> {
  const search = new KernelClearClosure(kernel ?? (await layoutClosuresForTests()));
  return withTopsMirror(
    {
      engine: search.engine,
      prepare: (clearance, studlessTops) => search.prepare(clearance, studlessTops, 1),
      begin: (...closure) => {
        const job = search.begin(...closure);
        return { advance: () => job.advance(1), drop: () => job.drop() };
      },
    },
    (tops) => search.mirrored(tops),
  );
}

export function settledClosures(kernel: ClosureKernel): ResumableClearClosure {
  const search = new KernelClearClosure(kernel);
  return withTopsMirror(
    {
      engine: search.engine,
      prepare: (clearance, studlessTops) =>
        search.prepare(clearance, studlessTops, Number.MAX_SAFE_INTEGER),
      begin: (...closure) => {
        const job = search.begin(...closure);
        return { advance: () => job.advance(Number.MAX_SAFE_INTEGER), drop: () => job.drop() };
      },
    },
    (tops) => search.mirrored(tops),
  );
}
