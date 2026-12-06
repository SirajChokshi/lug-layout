import * as v from "valibot";
import { Label } from "./document.ts";
import { Count, SafeInteger, strictMessage } from "./fields.ts";

export const SHEET_CONTENTS = ["placements", "tables"] as const;
export const SHEET_FORMATS = ["svg", "pdf", "png"] as const;
export const SHEET_PAPERS = ["a4", "letter", "a3"] as const;
export const SHEET_ORIENTATIONS = ["portrait", "landscape", "auto"] as const;
export const SHEET_PIXELS_PER_STUD_MAX = 32;
export const SHEET_DENOMINATOR_MAX = 100;

function quoted(values: ReadonlyArray<string>): string {
  return values.map((value) => `"${value}"`).join(", ");
}

function wholeUpTo(max: number, what: string) {
  const message = `must be ${what} 1-${max}`;
  return v.config(v.pipe(SafeInteger, v.minValue(1, message), v.maxValue(max, message)), {
    abortPipeEarly: true,
  });
}

const Paper = v.picklist(SHEET_PAPERS, `must be ${quoted(SHEET_PAPERS)}`);
const Orientation = v.picklist(SHEET_ORIENTATIONS, `must be ${quoted(SHEET_ORIENTATIONS)}`);

export const SheetLayoutV2 = v.variant(
  "kind",
  [
    v.strictObject({ kind: v.literal("whole") }, strictMessage),
    v.strictObject(
      {
        kind: v.literal("image"),
        pixelsPerStud: v.union(
          [v.literal("auto"), wholeUpTo(SHEET_PIXELS_PER_STUD_MAX, "a whole number of pixels")],
          `must be "auto" or a whole number of pixels 1-${SHEET_PIXELS_PER_STUD_MAX}`,
        ),
      },
      strictMessage,
    ),
    v.strictObject(
      { kind: v.literal("fit"), paper: Paper, orientation: Orientation },
      strictMessage,
    ),
    v.strictObject(
      {
        kind: v.literal("tiled"),
        paper: Paper,
        orientation: Orientation,
        denominator: wholeUpTo(SHEET_DENOMINATOR_MAX, "a scale denominator"),
        overlapMm: v.pipe(v.number(), v.finite("must be a finite number of mm"), v.minValue(0)),
      },
      strictMessage,
    ),
  ],
  `must be a layout of kind "whole", "image", "fit" or "tiled"`,
);
export type SheetLayoutV2 = v.InferOutput<typeof SheetLayoutV2>;

export const SheetAreaV2 = v.variant(
  "kind",
  [
    v.strictObject({ kind: v.literal("tables") }, strictMessage),
    v.strictObject({ kind: v.literal("each-table") }, strictMessage),
    v.strictObject(
      {
        kind: v.literal("table"),
        table: v.pipe(SafeInteger, v.minValue(1, "must be a table number, 1 or more")),
      },
      strictMessage,
    ),
  ],
  `must be an area of kind "tables", "each-table" or "table", or left out for the room`,
);
export type SheetAreaV2 = v.InferOutput<typeof SheetAreaV2>;

export const SheetSetRecordV2 = v.strictObject(
  {
    name: Label,
    content: v.picklist(SHEET_CONTENTS, `must be ${quoted(SHEET_CONTENTS)}`),
    area: v.exactOptional(SheetAreaV2),
    layers: v.array(
      v.pipe(v.string(), v.regex(/^[a-z]+(?:-[a-z]+)*$/u, "must be a sheet layer id")),
    ),
    layout: SheetLayoutV2,
    format: v.picklist(SHEET_FORMATS, `must be ${quoted(SHEET_FORMATS)}`),
  },
  strictMessage,
);
export type SheetSetRecordV2 = v.InferOutput<typeof SheetSetRecordV2>;

export const SHEETS_OF_UNLISTED_TABLES = "must each name a table its plan lists";

export function tableAreasListed(
  sets: ReadonlyArray<SheetSetRecordV2>,
  tables: ReadonlyArray<unknown>,
): boolean {
  return sets.every((set) => set.area?.kind !== "table" || set.area.table <= tables.length);
}

export const SheetSetListV2 = v.pipe(
  v.array(SheetSetRecordV2),
  v.minLength(1, "is empty: leave it out instead"),
);

export const PlanSheetsV2 = v.strictObject({ plan: Count, sets: SheetSetListV2 }, strictMessage);
export type PlanSheetsV2 = v.InferOutput<typeof PlanSheetsV2>;

function eachPlanOnce(entries: ReadonlyArray<PlanSheetsV2>): boolean {
  for (let i = 1; i < entries.length; i++) {
    if ((entries[i - 1]?.plan ?? 0) >= (entries[i]?.plan ?? 0)) return false;
  }
  return true;
}

export const PlanSheetsListV2 = v.exactOptional(
  v.pipe(
    v.array(PlanSheetsV2),
    v.minLength(1, "is empty: leave it out instead"),
    v.check((entries) => eachPlanOnce(entries), "must list each plan once, in ascending order"),
  ),
);
