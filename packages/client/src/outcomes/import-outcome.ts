import type { ImportReport, PartResolution, StudioReport } from "@brr/import";
import {
  MAX_SUBJECT_ID_LENGTH,
  settleOutcome,
  type Change,
  type Outcome,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import { REASON, SUBJECT, type ReasonCode } from "./outcome-codes.ts";
import type { OutcomeAction } from "./outcome-text.ts";
import type { RealSetUnread } from "../catalog/placeable-catalog.ts";
import type { ChosenFileKind } from "../edit/chosen-files.ts";

export interface ImportSkips {
  readonly skipped: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
}

export const NO_SKIPS: ImportSkips = { skipped: [], reasons: [] };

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

export function importSkips(
  report: ImportReport | null,
  studio: StudioReport | null = null,
): ImportSkips {
  if (report === null) return NO_SKIPS;
  const list = new SkipList();
  for (const line of studio?.unconvertedLines ?? []) {
    list.share(REASON.studioLineNotRead, {
      subject: { kind: SUBJECT.studioLine, id: `line ${line}`, name: `line ${line}` },
      count: 1,
    });
  }
  for (const line of report.damagedLines) {
    list.share(REASON.damagedLine, {
      subject: { kind: SUBJECT.modelLine, id: `line ${line}`, name: `line ${line}` },
      count: 1,
    });
  }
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
  const unsnappable = report.parts.filter(
    (part) => part.kind === "custom" && part.instances > 0 && part.connectors?.total === 0,
  );
  const skips = list.finish();
  return unsnappable.length === 0
    ? skips
    : withReason(skips, { code: REASON.nothingSnaps, subjects: unsnappable.map(partSubject) });
}

export function unreadConnectorParts(
  report: Pick<ImportReport, "refusedConnectorRecords"> | null,
): ReadonlyArray<Subject> {
  return (report?.refusedConnectorRecords ?? [])
    .filter(({ unread }) => unread === true)
    .map(({ partId }) => ({
      kind: SUBJECT.part,
      id: partId,
      name: partId.slice(partId.lastIndexOf("/") + 1),
    }));
}

export function withReason(skips: ImportSkips, reason: Reason): ImportSkips {
  return { skipped: skips.skipped, reasons: [...skips.reasons, reason] };
}

export type ImportedFileResult =
  | {
      readonly kind: "added";
      readonly file: string;
      readonly item: string;
      readonly listedAs: string | null;
      readonly recognisedAs?: string;
      readonly skips: ImportSkips;
      readonly realSetUnread?: RealSetUnread;
      readonly vehicleIssue?: string;
      readonly vehicleRuns?: boolean;
    }
  | {
      readonly kind: "already";
      readonly file: string;
      readonly item: string;
      readonly unread: ReadonlyArray<Subject>;
      readonly vehicleIssue?: string;
      readonly vehicleRuns?: boolean;
    }
  | {
      readonly kind: "refused";
      readonly file: string;
      readonly reason: string;
      readonly cause?: Reason;
      readonly retry: boolean;
      readonly skips: ImportSkips;
    }
  | { readonly kind: "cancelled"; readonly file: string }
  | {
      readonly kind: "not-a-model";
      readonly file: string;
      readonly holds: Exclude<ChosenFileKind, "model">;
    };

const NOT_A_MODEL_REASON: Readonly<Record<Exclude<ChosenFileKind, "model">, ReasonCode>> = {
  plan: REASON.planFile,
  world: REASON.worldFile,
  zip: REASON.zipFile,
  map: REASON.mapFile,
  other: REASON.notAModelFile,
};

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}

export function namedFile(file: string): Subject {
  return { kind: SUBJECT.file, id: file.slice(0, MAX_SUBJECT_ID_LENGTH), name: file };
}

function fileSubject(result: ImportedFileResult): Subject {
  if (result.kind === "added" || result.kind === "already") {
    return { kind: SUBJECT.catalogItem, id: result.item, name: result.file };
  }
  return namedFile(result.file);
}

function inFile({ skipped, reasons }: ImportSkips, file: string): ImportSkips {
  const scope = namedFile(file);
  return {
    skipped,
    reasons: reasons.map((reason) => ({ ...reason, subjects: [scope, ...reason.subjects] })),
  };
}

export function fileImportAction(file: string): OutcomeAction {
  return { name: `Import ${file}`, done: `${file} added`, object: "" };
}

export function importAction(results: ReadonlyArray<ImportedFileResult>): OutcomeAction {
  const [only] = results;
  if (results.length !== 1 || only === undefined) {
    return { name: `Import ${plural(results.length, "file", "files")}`, done: "Imported" };
  }
  const action = fileImportAction(only.file);
  return only.kind === "added" && only.recognisedAs !== undefined
    ? { ...action, done: `${action.done} as ${only.recognisedAs}` }
    : action;
}

function realSetUnreadReason(
  { set, reason }: RealSetUnread,
  scoped: ReadonlyArray<Subject>,
): Reason {
  return {
    code: REASON.realSetUnread,
    subjects: [...scoped, { kind: SUBJECT.officialSet, id: set }],
    detail: reason,
  };
}

class ImportOutcomeBuilder {
  readonly changes: Change[] = [];
  readonly reasons: Reason[] = [];

  because(reason: Reason): number {
    return this.reasons.push(reason) - 1;
  }

  skipFile(file: Subject, reason: Reason): void {
    this.changes.push({ kind: "skipped", subject: file, count: 1, reason: this.because(reason) });
  }

  addSkips({ skipped, reasons }: ImportSkips): void {
    const offset = this.reasons.length;
    this.reasons.push(...reasons);
    for (const change of skipped) {
      this.changes.push(
        change.kind === "skipped" ? { ...change, reason: change.reason + offset } : change,
      );
    }
  }
}

export function importOutcome(
  results: ReadonlyArray<ImportedFileResult>,
  held: string | null,
): Outcome {
  const outcome = new ImportOutcomeBuilder();
  const several = results.length > 1;
  for (const result of results) {
    const file = fileSubject(result);
    const scoped = several ? [file] : [];
    switch (result.kind) {
      case "added":
        outcome.changes.push({ kind: "added", subject: file });
        if (result.listedAs !== null) {
          outcome.because({ code: REASON.numberedName, subjects: [file], detail: result.listedAs });
        }
        outcome.addSkips(several ? inFile(result.skips, result.file) : result.skips);
        if (result.realSetUnread !== undefined) {
          outcome.because(realSetUnreadReason(result.realSetUnread, scoped));
        }
        if (result.vehicleIssue !== undefined) {
          outcome.because({
            code: REASON.vehicleWontRun,
            subjects: [file],
            detail: result.vehicleRuns
              ? `it runs, but ${result.vehicleIssue}`
              : result.vehicleIssue,
          });
        }
        break;
      case "already":
        outcome.because({ code: REASON.alreadyImported, subjects: [file] });
        if (result.unread.length > 0) {
          outcome.because({ code: REASON.connectorsUnreadHere, subjects: [...result.unread] });
        }
        if (result.vehicleIssue !== undefined) {
          outcome.because({
            code: REASON.vehicleWontRun,
            subjects: [file],
            detail: result.vehicleRuns
              ? `it runs, but ${result.vehicleIssue}`
              : result.vehicleIssue,
          });
        }
        break;
      case "refused":
        outcome.skipFile(
          file,
          result.cause === undefined
            ? { code: REASON.importRefused, subjects: scoped, detail: result.reason }
            : { ...result.cause, subjects: [...scoped, ...result.cause.subjects] },
        );
        outcome.addSkips(several ? inFile(result.skips, result.file) : result.skips);
        break;
      case "cancelled":
        outcome.skipFile(file, { code: REASON.importCancelled, subjects: scoped });
        break;
      case "not-a-model":
        outcome.skipFile(file, {
          code: NOT_A_MODEL_REASON[result.holds],
          subjects: scoped,
        });
        break;
      default: {
        const unhandled: never = result;
        throw new Error(`unhandled import result ${JSON.stringify(unhandled)}`);
      }
    }
  }
  const offered = results.filter((result) => result.kind === "added" || result.kind === "already");
  const heldFile = offered.find((result) => result.item === held);
  if (heldFile !== undefined && offered.length > 1) {
    const others = offered.filter((result) => result !== heldFile);
    outcome.because({
      code: REASON.heldOfImported,
      subjects: [heldFile, ...others].map(fileSubject),
    });
  }
  const unchanged = results.every(
    (result) => result.kind === "already" || result.kind === "cancelled",
  );
  return settleOutcome(outcome.changes, outcome.reasons, unchanged ? "no-change" : "refused");
}
