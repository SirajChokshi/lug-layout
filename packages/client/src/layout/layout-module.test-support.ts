import type { LayoutKernel } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { ILayoutKernelLoader } from "./layout-kernel-loader.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

export async function layoutKernelForTests(): Promise<LayoutKernel> {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

export class TestLayoutKernelLoader implements ILayoutKernelLoader {
  private loading: Promise<LayoutKernel> | null = null;

  load(): Promise<LayoutKernel> {
    this.loading ??= layoutKernelForTests();
    return this.loading;
  }
}
