import { isExportedCall, isExportedMemory, type ExportedCall } from "./layout-kernel.ts";

export const PLAN_MODULE_PROTOCOL = 1;

interface PlanExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  readonly protocol: ExportedCall;
  readonly floats: ExportedCall;
  readonly judge: ExportedCall;
}

function planExportsFrom(instance: Readonly<Record<string, unknown>>): PlanExports {
  const { memory } = instance;
  if (!isExportedMemory(memory)) throw new Error("module is not the brick-plan module (no memory)");
  const take = (name: string): ExportedCall => {
    const call = instance[name];
    if (!isExportedCall(call)) throw new Error(`module is not the brick-plan module (no ${name})`);
    return call;
  };
  return {
    memory,
    protocol: take("brr_plan_protocol"),
    floats: take("brr_plan_floats"),
    judge: take("brr_plan_judge"),
  };
}

export class PlanKernel {
  private readonly exports: PlanExports;

  constructor(instance: Readonly<Record<string, unknown>>) {
    this.exports = planExportsFrom(instance);
    const protocol = this.exports.protocol();
    if (protocol !== PLAN_MODULE_PROTOCOL) {
      throw new Error(
        `the plan module speaks protocol ${protocol}, but this app speaks protocol ${PLAN_MODULE_PROTOCOL}`,
      );
    }
  }

  runFrame(input: Float64Array): Float64Array {
    this.floats(input.length).set(input);
    const count = this.exports.judge(input.length);
    if (count < 0) throw new Error("the plan module could not read the runs staged for it");
    return this.floats(count).slice();
  }

  private floats(length: number): Float64Array {
    const at = this.exports.floats(length) >>> 0;
    return new Float64Array(this.exports.memory.buffer, at, length);
  }
}
