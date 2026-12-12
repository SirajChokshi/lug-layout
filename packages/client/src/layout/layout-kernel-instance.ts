import { LAYOUT_IMPORTS, LayoutKernel, layoutExportsFrom, type LayoutExports } from "@brr/domain";

export async function layoutKernelOf(module: WebAssembly.Module): Promise<LayoutKernel> {
  return new LayoutKernel(layoutExportsOf(await WebAssembly.instantiate(module, LAYOUT_IMPORTS)));
}

export function layoutExportsOf(instance: WebAssembly.Instance): LayoutExports {
  return layoutExportsFrom(instance.exports);
}
