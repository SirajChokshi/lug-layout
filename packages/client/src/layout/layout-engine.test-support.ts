import type { Container } from "inversify";
import { bindTestLayoutLoader, installTestLayoutKernel } from "./layout-module.test-support.ts";

export async function preloadedLayoutEngine(): Promise<(container: Container) => void> {
  return (container) => {
    bindTestLayoutLoader(container);
    void installTestLayoutKernel(container);
  };
}
