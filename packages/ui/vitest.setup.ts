import { mainThreadModules } from "@brr/client";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";

const LAYOUT_KERNEL_INSTALLER = Symbol.for("brr.client.LayoutKernelInstaller");

interface Installer {
  install(): Promise<{ readonly state: string }>;
}

const container = new Container();
container.load(
  ...mainThreadModules({
    bundleBaseUrl: "unused",
    disclaimer: "unused",
    startSimWorker: () => new MessageChannel().port1,
    engine: { layout: { bytes: await engineModuleBytes("layout") }, compiler: null },
  }),
);
const status = await container.get<Installer>(LAYOUT_KERNEL_INSTALLER).install();
if (status.state !== "loaded") {
  throw new Error(`the layout engine didn't load for the UI tests: ${status.state}`);
}
