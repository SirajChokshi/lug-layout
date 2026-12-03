import type { ImportReport, PartResolution, StudioReport } from "@brr/import";
import {
  MAX_SUBJECT_ID_LENGTH,
  settleOutcome,
  type Change,
  type Outcome,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import { REASON, SUBJECT } from "./outcome-codes.ts";
import type { OutcomeAction } from "./outcome-text.ts";

export interface NotDrawn {
  readonly instances: number;
  readonly text: string;
}

export type ImportedFileResult =
  | {
      readonly kind: "added";
      readonly file: string;
      readonly item: string;
      readonly listedAs: string | null;
      readonly notDrawn: NotDrawn | null;
    }
  | { readonly kind: "already"; readonly file: string; readonly item: string }
  | {
      readonly kind: "refused";
      readonly file: string;
      readonly reason: string;
      readonly retry: boolean;
    }
  | { readonly kind: "cancelled"; readonly file: string }
  | { readonly kind: "not-a-model"; readonly file: string; readonly world: boolean };

const NAMED_AT_MOST = 3;
const DRAWN_KINDS: ReadonlySet<PartResolution["kind"]> = new Set(["bundle", "compiled", "custom"]);

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}

function named(names: ReadonlyArray<string>): string {
  const shown = names.slice(0, NAMED_AT_MOST).join(", ");
  return names.length > NAMED_AT_MOST ? `${shown} and ${names.length - NAMED_AT_MOST} more` : shown;
}

export function notDrawnSummary(
  report: ImportReport,
  studio: StudioReport | null,
): NotDrawn | null {
  const unread = studio?.unconvertedLines ?? [];
  const instances = report.instanceCount - report.drawnInstanceCount + unread.length;
  if (instances <= 0) return null;
  const undrawn = report.parts.filter((part) => !DRAWN_KINDS.has(part.kind));
  const causes = [
    ...(undrawn.length > 0
      ? [`parts it can't draw: ${named(undrawn.map((part) => part.reference))}`]
      : []),
    ...(report.unknownColors.length > 0
      ? [
          `colours it doesn't know: ${named(report.unknownColors.map((color) => String(color.code)))}`,
        ]
      : []),
    ...(unread.length > 0
      ? [`Studio part lines it can't read: ${named(unread.map((line) => `line ${line}`))}`]
      : []),
  ];
  const total = report.instanceCount + unread.length;
  const verb = instances === 1 ? "isn't" : "aren't";
  const head = `${plural(instances, "part", "parts")} of ${total.toLocaleString("en")} ${verb} drawn`;
  return { instances, text: causes.length > 0 ? `${head} (${causes.join("; ")})` : head };
}

function fileSubject(result: ImportedFileResult): Subject {
  const id = result.kind === "added" || result.kind === "already" ? result.item : result.file;
  return { kind: SUBJECT.modelFile, id: id.slice(0, MAX_SUBJECT_ID_LENGTH), name: result.file };
}

export function importAction(results: ReadonlyArray<ImportedFileResult>): OutcomeAction {
  const [only] = results;
  return results.length === 1 && only !== undefined
    ? { name: `Import ${only.file}`, done: "Imported" }
    : { name: `Import ${plural(results.length, "file", "files")}`, done: "Imported" };
}

export function importOutcome(
  results: ReadonlyArray<ImportedFileResult>,
  held: string | null,
): Outcome {
  const changes: Change[] = [];
  const reasons: Reason[] = [];
  const because = (reason: Reason): number => reasons.push(reason) - 1;
  for (const result of results) {
    const file = fileSubject(result);
    switch (result.kind) {
      case "added":
        changes.push({ kind: "added", subject: file });
        if (result.listedAs !== null) {
          because({ code: REASON.listedAs, subjects: [file], detail: result.listedAs });
        }
        if (result.notDrawn !== null) {
          changes.push({
            kind: "skipped",
            subject: { kind: SUBJECT.part, id: file.id },
            count: result.notDrawn.instances,
            reason: because({
              code: REASON.partsNotDrawn,
              subjects: [file],
              detail: result.notDrawn.text,
            }),
          });
        }
        break;
      case "already":
        because({ code: REASON.alreadyImported, subjects: [file] });
        break;
      case "refused":
        changes.push({
          kind: "skipped",
          subject: file,
          count: 1,
          reason: because({ code: REASON.importRefused, subjects: [file], detail: result.reason }),
        });
        break;
      case "cancelled":
        changes.push({
          kind: "skipped",
          subject: file,
          count: 1,
          reason: because({ code: REASON.importCancelled, subjects: [file] }),
        });
        break;
      case "not-a-model":
        changes.push({
          kind: "skipped",
          subject: file,
          count: 1,
          reason: because({
            code: result.world ? REASON.worldFile : REASON.notAModelFile,
            subjects: [file],
          }),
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
    because({
      code: REASON.heldOfImported,
      subjects: [heldFile, ...others].map(fileSubject),
    });
  }
  const unchanged = results.every(
    (result) => result.kind === "already" || result.kind === "cancelled",
  );
  return settleOutcome(changes, reasons, unchanged ? "no-change" : "refused");
}
