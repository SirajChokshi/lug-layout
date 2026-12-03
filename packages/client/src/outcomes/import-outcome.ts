import type { ImportReport, PartResolution } from "@brr/import";
import {
  settleOutcome,
  type Change,
  type Outcome,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import { REASON, SUBJECT, type ReasonCode } from "./outcome-codes.ts";
import type { OutcomeAction } from "./outcome-text.ts";

export interface ImportSkips {
  readonly skipped: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
}

const NO_SKIPS: ImportSkips = { skipped: [], reasons: [] };

function partSubject(part: PartResolution): Subject {
  return { kind: SUBJECT.part, id: part.reference };
}

interface Skip {
  readonly subject: Subject;
  readonly count: number;
}

type PartReason =
  | { readonly code: ReasonCode; readonly shared: true }
  | { readonly code: ReasonCode; readonly shared: false; readonly detail: string };

function partReason(part: PartResolution): PartReason | null {
  switch (part.kind) {
    case "bundle":
    case "compiled":
    case "custom":
      return null;
    case "notInLibrary":
      return { code: REASON.partNotInLibrary, shared: true };
    case "rejected":
      return { code: REASON.partUnofficial, shared: true };
    case "missingSubfile":
      return { code: REASON.partSubfileMissing, shared: false, detail: part.missing };
    case "inlineDiffers":
      return {
        code: REASON.partRefused,
        shared: false,
        detail: "the file's own copy differs from the LDraw library part",
      };
    case "customRefused":
    case "malformed":
    case "tooLarge":
    case "failed":
      return { code: REASON.partRefused, shared: false, detail: part.message };
    default: {
      const unhandled: never = part;
      throw new Error(`unhandled part resolution ${JSON.stringify(unhandled)}`);
    }
  }
}

class SkipList {
  readonly skipped: Change[] = [];
  readonly reasons: Reason[] = [];
  private readonly shared = new Map<ReasonCode, Skip[]>();

  share(code: ReasonCode, skip: Skip): void {
    const skips = this.shared.get(code) ?? [];
    skips.push(skip);
    this.shared.set(code, skips);
  }

  explain(reason: Reason, skips: ReadonlyArray<Skip>): void {
    const at = this.reasons.length;
    this.reasons.push(reason);
    for (const { subject, count } of skips) {
      this.skipped.push({ kind: "skipped", subject, count, reason: at });
    }
  }

  finish(): ImportSkips {
    for (const [code, skips] of this.shared) {
      this.explain({ code, subjects: skips.map(({ subject }) => subject) }, skips);
    }
    return { skipped: this.skipped, reasons: this.reasons };
  }
}

export function importSkips(report: ImportReport | null): ImportSkips {
  if (report === null) return NO_SKIPS;
  const list = new SkipList();
  for (const part of report.parts) {
    const why = partReason(part);
    if (why === null || part.instances === 0) continue;
    const skip = { subject: partSubject(part), count: part.instances };
    if (why.shared) list.share(why.code, skip);
    else list.explain({ code: why.code, subjects: [skip.subject], detail: why.detail }, [skip]);
  }
  for (const { code, instances } of report.unknownColors) {
    if (instances === 0) continue;
    list.share(REASON.unknownColour, {
      subject: { kind: SUBJECT.colour, id: String(code), name: `colour ${code}` },
      count: instances,
    });
  }
  for (const { section, occurrences } of report.looseGeometry) {
    if (occurrences === 0) continue;
    list.share(REASON.looseGeometry, {
      subject: { kind: SUBJECT.modelSection, id: section },
      count: occurrences,
    });
  }
  return list.finish();
}

export function importAction(file: string, listedAs: string | null): OutcomeAction {
  return {
    name: `Import ${file}`,
    done: listedAs === null ? `${file} added` : `${file} added as ${listedAs}`,
    object: "",
  };
}

export function importedOutcome(item: string, file: string, skips: ImportSkips): Outcome {
  const added: Change = {
    kind: "added",
    subject: { kind: SUBJECT.catalogItem, id: item, name: file },
  };
  return settleOutcome([added, ...skips.skipped], skips.reasons, "refused");
}

export function refusedImportOutcome(refusal: string, skips: ImportSkips): Outcome {
  const offset = 1;
  const skipped = skips.skipped.map((change) =>
    change.kind === "skipped" ? { ...change, reason: change.reason + offset } : change,
  );
  return settleOutcome(
    skipped,
    [{ code: REASON.explained, subjects: [], detail: refusal }, ...skips.reasons],
    "refused",
  );
}
