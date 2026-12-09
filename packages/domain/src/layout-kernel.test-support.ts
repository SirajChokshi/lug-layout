import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { LayoutKernel, layoutExportsFrom } from "./layout-kernel.ts";

const layoutModule = new WebAssembly.Module(await engineModuleBytes("layout"));

export function freshLayoutKernel(): LayoutKernel {
  return new LayoutKernel(layoutExportsFrom(new WebAssembly.Instance(layoutModule, {}).exports));
}
