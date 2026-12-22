import { LAYOUT_IMPORTS, LayoutKernel, layoutExportsFrom } from "@brr/domain";
import {
  PLAN_PROTOCOL,
  RpcEndpoint,
  type PlanWorkerReply,
  type PlanWorkerRequest,
  type RpcPort,
} from "@brr/rpc";

export function servePlan(port: RpcPort): void {
  const endpoint = new RpcEndpoint<PlanWorkerReply, PlanWorkerRequest>(port, PLAN_PROTOCOL);
  let kernel: Promise<LayoutKernel> | null = null;
  endpoint.listen((message, id) => {
    switch (message.kind) {
      case "layout":
        kernel = WebAssembly.instantiate(message.module, LAYOUT_IMPORTS).then(
          (instance) => new LayoutKernel(layoutExportsFrom(instance.exports)),
        );
        return;
      case "judge":
        (kernel ?? Promise.reject(new Error("the plan worker has no layout module")))
          .then((loaded) => {
            const output = loaded.runFrame(message.input);
            endpoint.reply(id, { kind: "judged", output }, [output.buffer]);
          })
          .catch((error: unknown) =>
            endpoint.reply(id, {
              kind: "failed",
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        return;
      default: {
        const unhandled: never = message;
        throw new Error(`unhandled plan worker message ${String(unhandled)}`);
      }
    }
  });
}

export function inProcessPlanWorker(): RpcPort {
  const channel = new MessageChannel();
  servePlan(channel.port1);
  channel.port1.start();
  channel.port2.start();
  return channel.port2;
}
