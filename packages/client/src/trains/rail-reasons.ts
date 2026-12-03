import type { Reason } from "@brr/domain";

export type RailReason =
  | Reason<"rolling.off-rails">
  | Reason<"rolling.seat-by-click">
  | Reason<"rolling.cuts-train">;
