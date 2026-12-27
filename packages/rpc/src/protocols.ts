import type { RpcProtocol } from "./rpc-endpoint.ts";

export const SIM_PROTOCOL: RpcProtocol = { name: "brr.sim", version: 6 };
export const IMPORT_PROTOCOL: RpcProtocol = { name: "brr.import", version: 1 };
export const BAKE_HELPER_PROTOCOL: RpcProtocol = { name: "brr.bakeHelper", version: 1 };
export const LAYOUT_RPC_PROTOCOL: RpcProtocol = { name: "brr.layout", version: 2 };
export const LAYOUT_MOVE_PROTOCOL: RpcProtocol = { name: "brr.layoutMove", version: 1 };
export const LINK_PROGRESS_PROTOCOL: RpcProtocol = { name: "brr.linkProgress", version: 1 };

export type BakeHelperHandoff =
  | { readonly kind: "useBakeHelpers"; readonly ports: ReadonlyArray<MessagePort> }
  | { readonly kind: "serveBakes"; readonly port: MessagePort };

export type ModelResultsRequest =
  | { readonly id: number; readonly kind: "get"; readonly key: string }
  | { readonly id: number; readonly kind: "put"; readonly key: string; readonly bytes: Uint8Array };

export interface ModelResultsReply {
  readonly id: number;
  readonly ok: boolean;
  readonly bytes?: Uint8Array<ArrayBuffer>;
}

export interface LayoutWorkerStart {
  readonly kind: "start";
  readonly module: WebAssembly.Module;
  readonly results?: {
    readonly digest: string;
    readonly port: MessagePort;
  };
}
