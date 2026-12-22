import { LAYOUT_IMPORTS, LayoutKernel, layoutExportsFrom } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { PLAN_PROTOCOL, RpcEndpoint, type PlanWorkerReply, type PlanWorkerRequest } from "@brr/rpc";
import { runJudge } from "./run-frame-judge.ts";

export function serveRunFramesInTests(): void {
  runJudge.prepare(() => {
    const channel = new MessageChannel();
    const endpoint = new RpcEndpoint<PlanWorkerReply, PlanWorkerRequest>(
      channel.port1,
      PLAN_PROTOCOL,
    );
    let kernel: LayoutKernel | null = null;
    endpoint.listen((message, id) => {
      if (message.kind === "layout") {
        kernel = new LayoutKernel(
          layoutExportsFrom(new WebAssembly.Instance(message.module, LAYOUT_IMPORTS).exports),
        );
        return;
      }
      if (kernel === null) {
        endpoint.reply(id, { kind: "failed", message: "the plan worker has no layout module" });
        return;
      }
      const output = kernel.runFrame(message.input);
      endpoint.reply(id, { kind: "judged", output }, [output.buffer]);
    });
    channel.port1.start();
    channel.port2.start();
    return {
      port: channel.port2,
      layout: engineModuleBytes("layout").then((bytes) => new WebAssembly.Module(bytes)),
    };
  });
}
