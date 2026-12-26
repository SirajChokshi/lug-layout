import { LAYOUT_IMPORTS, LayoutKernel, layoutExportsFrom } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { runJudge, servePlanRequests } from "./run-frame-judge.ts";

export function serveRunFramesInTests(): void {
  runJudge.prepare(() => {
    const channel = new MessageChannel();
    servePlanRequests(channel.port1, (module) =>
      Promise.resolve(
        new LayoutKernel(
          layoutExportsFrom(new WebAssembly.Instance(module, LAYOUT_IMPORTS).exports),
        ),
      ),
    );
    channel.port1.start();
    channel.port2.start();
    return {
      port: channel.port2,
      layout: engineModuleBytes("layout").then((bytes) => new WebAssembly.Module(bytes)),
    };
  });
}
