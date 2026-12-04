import type { Outcome, Subject } from "@brr/schema/outcome";
import { inject, injectable } from "inversify";
import { NO_LATTICE_REASON } from "../catalog/placeable-catalog.ts";
import type { IOutcomes, ReportedOutcome } from "../outcomes/outcome-channel.ts";
import { REASON } from "../outcomes/outcome-codes.ts";
import { spokenText } from "../outcomes/outcome-text.ts";
import { EDITOR, OUTCOMES } from "../tokens.ts";
import type {
  EditorSnapshot,
  IEditor,
  ModelImportView,
  ReplacedCopiesView,
  ReplaceOfferView,
} from "./editor.ts";
import { numberedText } from "./numbered-name.ts";

export type NoticeTone = "progress" | "note" | "warn" | "error";

export interface NoticeAction {
  readonly label: string;
  run(): void;
}

export interface Notice {
  readonly id: number;
  readonly tone: NoticeTone;
  readonly text: string;
  readonly action?: NoticeAction;
}

type NoticeSource = "model-import" | "outcome" | "catalog" | "frame";

interface SourcedNotice extends Notice {
  readonly source: NoticeSource;
}

export interface INotices {
  subscribe(listener: () => void): () => void;
  notices(): ReadonlyArray<Notice>;
  dismiss(id: number): void;
}

function addedText({ file, numbered }: ModelImportView): string {
  return numbered === undefined ? `${file} added` : `${file} added as ${numberedText(numbered)}`;
}

function sameNameText({ numbered }: ModelImportView): string {
  return numbered === undefined ? "" : `; the library already has a different ${numbered.name}`;
}

function statusText(view: ModelImportView): string {
  switch (view.status) {
    case "importing":
      return `Importing ${view.file}…`;
    case "checking":
      return `${addedText(view)}, checking studs`;
    case "placeable":
      return `${addedText(view)}${sameNameText(view)}`;
    case "check-failed":
      return `${addedText(view)}, ${view.reason ?? "stud check failed"}${sameNameText(view)}`;
    case "refused":
      return `Can't place ${view.file}: ${view.reason ?? NO_LATTICE_REASON}`;
    case "held":
      return `${view.file} held as layout${view.reason === null ? "" : `: ${view.reason}`}`;
    default: {
      const unhandled: never = view.status;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function settled(view: ModelImportView): boolean {
  return view.status !== "importing" && view.status !== "checking";
}

function importText(view: ModelImportView): string {
  if (view.outcome !== undefined && settled(view)) return spokenText(view.outcome.text);
  return statusText(view);
}

export function modelImportText(view: ModelImportView): string {
  const status = importText(view);
  return view.replaced === undefined ? status : `${status}. ${replacedText(view.replaced)}`;
}

function placedCopies(count: number): string {
  return `${count} placed ${count === 1 ? "copy" : "copies"}`;
}

export function replaceOfferText({ name, copies, authorStated }: ReplaceOfferView): string {
  return `Replace ${placedCopies(copies)} of ${name}${authorStated ? "" : " (author not stated)"}`;
}

export function replacedText({ name, replaced, kept }: ReplacedCopiesView): string {
  const done = `Replaced ${placedCopies(replaced)} of ${name}.`;
  if (kept.length === 0) return done;
  const left = kept.map(({ label, x, z, reason }) => `${label} at x ${x}, z ${z}: ${reason}`);
  return `${done} Left ${kept.length} as ${kept.length === 1 ? "it was" : "they were"}: ${left.join("; ")}.`;
}

export function modelImportWarns(view: ModelImportView): boolean {
  if ((view.replaced?.kept.length ?? 0) > 0) return true;
  if (view.outcome !== undefined && settled(view)) {
    const { tone } = view.outcome.text;
    return tone === "partial" || tone === "refused";
  }
  return (
    view.status === "refused" ||
    view.status === "check-failed" ||
    (view.status === "held" && view.reason !== null)
  );
}

function subjectsOf({ changes, reasons }: Outcome): ReadonlyArray<Subject> {
  const changed = changes.flatMap((change) => {
    if ("subjects" in change) return change.subjects;
    return change.subject === undefined ? [] : [change.subject];
  });
  return [...changed, ...reasons.flatMap((reason) => reason.subjects)];
}

function namesFile(outcome: Outcome, file: string): boolean {
  return subjectsOf(outcome).some((subject) => subject.name === file);
}

export function outcomeTone({ outcome, text }: ReportedOutcome): NoticeTone {
  switch (text.tone) {
    case "done":
    case "unchanged":
      return "note";
    case "partial":
      return "warn";
    case "refused":
      return outcome.reasons.some((reason) => reason.code === REASON.failed) ? "error" : "warn";
    default: {
      const unhandled: never = text.tone;
      throw new Error(`unhandled tone ${String(unhandled)}`);
    }
  }
}

@injectable()
export class NoticeService implements INotices {
  private readonly listeners = new Set<() => void>();
  private shown: ReadonlyArray<SourcedNotice> = [];
  private serial = 0;
  private modelImport: ModelImportView | null = null;
  private catalogError: string | null = null;
  private frameRefusal: string | null = null;
  private toldOutcome = 0;
  private errorBeforeImport: string | null = null;

  private readonly cancelImport: NoticeAction;

  constructor(
    @inject(EDITOR) editor: IEditor,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
  ) {
    this.cancelImport = { label: "Cancel", run: () => editor.cancelImport() };
    editor.subscribe(() => this.notice(editor.snapshot()));
    outcomes.subscribe(() => this.outcomeReported());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notices(): ReadonlyArray<Notice> {
    return this.shown;
  }

  dismiss(id: number): void {
    const dismissed = this.shown.find((notice) => notice.id === id);
    if (dismissed === undefined) return;
    if (dismissed.source === "outcome") this.errorBeforeImport = null;
    this.shown = this.shown.filter((notice) => notice.id !== id);
    this.changed();
  }

  private outcomeReported(): void {
    const latest = this.outcomes.latest();
    if (latest === null || latest.serial === this.toldOutcome || latest.surface !== "document") {
      return;
    }
    this.toldOutcome = latest.serial;
    const tone = outcomeTone(latest);
    const waiting = this.errorBeforeImport;
    if (waiting !== null && tone !== "error" && namesFile(latest.outcome, waiting)) {
      this.errorBeforeImport = null;
      return;
    }
    this.errorBeforeImport = tone === "error" ? this.unreportedImport() : null;
    this.show("outcome", { tone, text: spokenText(latest.text) });
    this.changed();
  }

  private unreportedImport(): string | null {
    const view = this.modelImport;
    return view !== null && view.outcome === undefined ? view.file : null;
  }

  private notice({ modelImport, catalogError, frameRefusal }: EditorSnapshot): void {
    const before = this.shown;
    if (modelImport !== this.modelImport) {
      const started =
        modelImport?.status === "importing" &&
        (this.modelImport?.status !== "importing" || this.modelImport.file !== modelImport.file);
      this.modelImport = modelImport;
      const progress = modelImport !== null && !settled(modelImport);
      const cancellable = modelImport?.status === "importing";
      if (started) {
        this.errorBeforeImport = null;
        this.show("outcome", null);
      }
      this.show(
        "model-import",
        progress
          ? {
              tone: "progress",
              text: modelImportText(modelImport),
              ...(cancellable ? { action: this.cancelImport } : {}),
            }
          : null,
      );
    }
    if (catalogError !== this.catalogError) {
      this.catalogError = catalogError;
      this.show("catalog", catalogError === null ? null : { tone: "error", text: catalogError });
    }
    if (frameRefusal !== this.frameRefusal) {
      this.frameRefusal = frameRefusal;
      this.show("frame", frameRefusal === null ? null : { tone: "warn", text: frameRefusal });
    }
    if (this.shown !== before) this.changed();
  }

  private show(source: NoticeSource, notice: Omit<Notice, "id"> | null): void {
    const others = this.shown.filter((shown) => shown.source !== source);
    if (notice === null) {
      if (others.length < this.shown.length) this.shown = others;
      return;
    }
    this.serial += 1;
    this.shown = [...others, { ...notice, id: this.serial, source }];
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
