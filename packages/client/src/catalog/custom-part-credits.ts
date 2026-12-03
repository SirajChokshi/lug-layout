import type { ImportReport, PartResolution } from "@brr/import";
import type { ImportPartCredits, PartFileCredit } from "../credits/credits-view.ts";

type CustomPart = Extract<PartResolution, { readonly kind: "custom" }>;
type CompiledPart = Extract<PartResolution, { readonly kind: "compiled" }>;

function isCustomPart(part: PartResolution): part is CustomPart {
  return part.kind === "custom";
}

function isCompiledPart(part: PartResolution): part is CompiledPart {
  return part.kind === "compiled";
}

function credit(reference: string, part: CustomPart | CompiledPart): PartFileCredit {
  return {
    reference,
    title: part.header.title,
    author: part.header.author,
    license: part.header.license,
  };
}

export function importPartCredits(report: ImportReport): ImportPartCredits {
  return {
    custom: report.parts.filter(isCustomPart).map((part) => credit(part.reference, part)),
    library: report.parts.filter(isCompiledPart).map((part) => credit(part.file, part)),
  };
}
