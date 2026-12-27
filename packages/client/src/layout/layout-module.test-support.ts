import type { LayoutKernel } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { Container } from "inversify";
import type { EngineModuleSources } from "../engine/engine-modules.ts";
import { LAYOUT_KERNEL_INSTALLER, LAYOUT_KERNEL_LOADER } from "../tokens.ts";
import { layoutModuleError } from "./layout-kernel-installer.ts";
import type { ILayoutKernelLoader } from "./layout-kernel-loader.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

let compiledLayout: Promise<WebAssembly.Module> | undefined;

export function layoutModuleBytes(): Promise<Uint8Array<ArrayBuffer>> {
  return engineModuleBytes("layout");
}

export async function layoutEngine(): Promise<EngineModuleSources> {
  return { layout: { bytes: await layoutModuleBytes() }, compiler: null, sim: null };
}

export async function layoutKernelForTests(): Promise<LayoutKernel> {
  compiledLayout ??= layoutModuleBytes().then((bytes) => new WebAssembly.Module(bytes));
  return layoutKernelOf(await compiledLayout);
}

export class TestLayoutKernelLoader implements ILayoutKernelLoader {
  private loading: Promise<LayoutKernel> | null = null;

  load(): Promise<LayoutKernel> {
    this.loading ??= layoutKernelForTests();
    return this.loading;
  }

  separate(): Promise<LayoutKernel> {
    return layoutKernelForTests();
  }
}

export function bindTestLayoutLoader(container: Container): void {
  container.rebind(LAYOUT_KERNEL_LOADER).toConstantValue(new TestLayoutKernelLoader());
}

export async function installTestLayoutKernel(container: Container): Promise<void> {
  bindTestLayoutLoader(container);
  const status = await container.get(LAYOUT_KERNEL_INSTALLER).install();
  if (status.state !== "loaded") throw new Error(layoutModuleError(status));
}

export const testRoads: LayoutKernel = await layoutKernelForTests();
