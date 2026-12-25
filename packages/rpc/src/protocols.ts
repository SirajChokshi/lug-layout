import type { RpcProtocol } from "./rpc-endpoint.ts";

export const PLAN_PROTOCOL: RpcProtocol = { name: "brr.plan", version: 1 };
export const SIM_PROTOCOL: RpcProtocol = { name: "brr.sim", version: 6 };
export const IMPORT_PROTOCOL: RpcProtocol = { name: "brr.import", version: 1 };
export const BAKE_HELPER_PROTOCOL: RpcProtocol = { name: "brr.bakeHelper", version: 1 };
export const LAYOUT_RPC_PROTOCOL: RpcProtocol = { name: "brr.layout", version: 2 };
export const LAYOUT_MOVE_PROTOCOL: RpcProtocol = { name: "brr.layoutMove", version: 1 };
export const LINK_PROGRESS_PROTOCOL: RpcProtocol = { name: "brr.linkProgress", version: 1 };

export type BakeHelperHandoff =
  | { readonly kind: "useBakeHelpers"; readonly ports: ReadonlyArray<MessagePort> }
  | { readonly kind: "serveBakes"; readonly port: MessagePort };

export interface LayoutWorkerStart {
  readonly kind: "start";
  readonly module: WebAssembly.Module;
}

export type PlanWorkerRequest =
  | { readonly kind: "layout"; readonly module: WebAssembly.Module }
  | { readonly kind: "judge"; readonly input: Float64Array };

export type PlanWorkerReply =
  | { readonly kind: "judged"; readonly output: Float64Array }
  | { readonly kind: "failed"; readonly message: string };
