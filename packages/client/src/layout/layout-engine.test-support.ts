import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { LAYOUT_KERNEL_INSTALLER } from "../tokens.ts";
import { layoutEngine } from "./layout-module.test-support.ts";

export async function preloadedLayoutEngine(): Promise<(container: Container) => void> {
  const bootstrap = new Container();
  bootstrap.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
    }),
  );
  const installer = bootstrap.get(LAYOUT_KERNEL_INSTALLER);
  const status = await installer.install();
  if (status.state !== "loaded") {
    throw new Error(`the layout engine didn't load for this test: ${status.state}`);
  }
  return (container) => {
    container.rebind(LAYOUT_KERNEL_INSTALLER).toConstantValue(installer);
  };
}
