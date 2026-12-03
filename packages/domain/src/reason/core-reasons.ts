import type { Reason } from "./reason.ts";

export type CoreReason =
  | Reason<"core.overlap">
  | Reason<"core.no-support">
  | Reason<"core.lift-strands">
  | Reason<"core.shapes-pending">
  | Reason<"core.shape-missing", { readonly part: string }>
  | Reason<"core.connectors-pending">;

export type LayerReason = Reason<"layers.locked"> | Reason<"layers.hidden">;
