import type { UncountedItem, UncountedWhy } from "@brr/domain";
import type { ImportReport } from "@brr/import";
import { importSkips } from "../outcomes/import-outcome.ts";
import { SUBJECT } from "../outcomes/outcome-codes.ts";
import { reasonText } from "../outcomes/reason-text.ts";

export type ImportGap = Omit<UncountedItem, "source">;

const WHY_OF_SUBJECT: Readonly<Record<string, UncountedWhy>> = {
  [SUBJECT.part]: "partNotFound",
  [SUBJECT.colour]: "unknownColour",
  [SUBJECT.modelSection]: "looseGeometry",
};

export function importGaps(report: ImportReport): ReadonlyArray<ImportGap> {
  const { skipped, reasons } = importSkips(report);
  return skipped.flatMap((change): ImportGap[] => {
    if (change.kind !== "skipped" || change.subject === undefined) return [];
    const { subject, count } = change;
    const why = WHY_OF_SUBJECT[subject.kind];
    const reason = reasons[change.reason];
    if (why === undefined || reason === undefined) return [];
    return [
      {
        item: subject.name ?? subject.id,
        ldrawColor: null,
        quantity: why === "looseGeometry" ? null : count,
        why,
        reason: reasonText({ ...reason, subjects: [subject] }),
      },
    ];
  });
}

export function importGapItems(
  source: string,
  gaps: ReadonlyArray<ImportGap>,
  placements: number,
): ReadonlyArray<UncountedItem> {
  return gaps.map((gap) => ({
    ...gap,
    source,
    quantity: gap.quantity === null ? null : gap.quantity * placements,
  }));
}
