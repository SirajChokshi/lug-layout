import type { Reason } from "@brr/domain";

export type RoadReason = Reason<"roads.overlap", { readonly cells: number }>;
