import {
  LAYOUT_IMPORTS,
  LayoutKernel,
  layoutExportsFrom,
  type StagedModelTable,
} from "@brr/domain";

export class LayoutModuleTables {
  private readonly kernel: LayoutKernel;

  constructor(module: WebAssembly.Module) {
    const instance = new WebAssembly.Instance(module, LAYOUT_IMPORTS);
    this.kernel = new LayoutKernel(layoutExportsFrom(instance.exports));
  }

  modelTable(staged: StagedModelTable): Uint32Array {
    return this.kernel.modelTable(staged);
  }
}
