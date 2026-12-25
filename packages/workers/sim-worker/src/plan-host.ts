import { PlanKernel } from "@brr/domain";
import {
  PLAN_PROTOCOL,
  RpcEndpoint,
  type PlanWorkerReply,
  type PlanWorkerRequest,
  type RpcPort,
} from "@brr/rpc";

export function servePlan(port: RpcPort): void {
  const endpoint = new RpcEndpoint<PlanWorkerReply, PlanWorkerRequest>(port, PLAN_PROTOCOL);
  let kernel: Promise<PlanKernel> | null = null;
  endpoint.listen((message, id) => {
    switch (message.kind) {
      case "engine":
        kernel = WebAssembly.instantiate(message.module).then(
          (instance) => new PlanKernel(instance.exports),
        );
        return;
      case "judge":
        (kernel ?? Promise.reject(new Error("the plan worker has no plan module")))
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
