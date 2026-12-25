import type { EditKind } from "@brr/domain";
import { REASON, type ReasonCode } from "./outcome-codes.ts";

export type HistoryBegan = "new" | "load" | "open";

export function stepEditsWorld(kind: EditKind | null): boolean {
  return kind !== "ruler";
}

export interface HistoryStart {
  readonly redoDepth: number;
  readonly began: HistoryBegan;
}

export function emptyUndoReason({ redoDepth, began }: HistoryStart): ReasonCode {
  if (redoDepth > 0) return REASON.nothingToUndo;
  switch (began) {
    case "new":
      return REASON.nothingToUndo;
    case "load":
      return REASON.historyAfterLoad;
    case "open":
      return REASON.historyPerWorld;
    default: {
      const unhandled: never = began;
      throw new Error(`unhandled history start ${String(unhandled)}`);
    }
  }
}
