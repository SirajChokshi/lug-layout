import type { LayoutKernel } from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_MODULE_URL } from "../tokens.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

export interface ILayoutKernelLoader {
  load(): Promise<LayoutKernel | null>;
}

@injectable()
export class LayoutKernelLoader implements ILayoutKernelLoader {
  private loading: Promise<LayoutKernel | null> | null = null;

  constructor(@inject(LAYOUT_MODULE_URL) private readonly url: string | null) {}

  load(): Promise<LayoutKernel | null> {
    this.loading ??= this.compile();
    return this.loading;
  }

  private async compile(): Promise<LayoutKernel | null> {
    if (this.url === null) return null;
    const response = await fetch(this.url);
    if (!response.ok)
      throw new Error(`the layout module at ${this.url} answered ${response.status}`);
    return layoutKernelOf(await WebAssembly.compile(await response.arrayBuffer()));
  }
}
