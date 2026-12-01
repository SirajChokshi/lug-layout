import { readFile } from "node:fs/promises";
import type { LayoutKernel } from "@brr/domain";
import type { ILayoutKernelLoader } from "./layout-kernel-loader.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const BUILT_MODULE = new URL("../../../layout-wasm/dist/brick-layout.wasm", import.meta.url);

export async function layoutModuleBytes(): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await readFile(BUILT_MODULE));
}

export async function layoutKernelForTests(): Promise<LayoutKernel> {
  return layoutKernelOf(new WebAssembly.Module(await layoutModuleBytes()));
}

export class TestLayoutKernelLoader implements ILayoutKernelLoader {
  private loading: Promise<LayoutKernel> | null = null;

  load(): Promise<LayoutKernel> {
    this.loading ??= layoutKernelForTests();
    return this.loading;
  }
}
