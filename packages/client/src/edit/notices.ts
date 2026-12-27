import type { Outcome, Subject } from "@brr/schema/outcome";
import { inject, injectable } from "inversify";
import { OFF_GRID } from "../catalog/placeable-catalog.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import type { IConfirmations } from "../outcomes/confirmations.ts";
import type { IOutcomes, ReportedOutcome } from "../outcomes/outcome-channel.ts";
import { REASON, SUBJECT } from "../outcomes/outcome-codes.ts";
import { spokenText } from "../outcomes/outcome-text.ts";
import { BLUEBRICK_MAP_FILE } from "./chosen-files.ts";
import { CONFIRMATIONS, EDITOR, OUTCOMES } from "../tokens.ts";
import type {
  EditorSnapshot,
  IEditor,
  ModelImportStatus,
  ModelImportView,
  ReplacedCopiesView,
  ModuleUpdateView,
} from "./editor.ts";
import type { WorldFileOpeningView } from "./world-session.ts";
import type { RequestedMeshFailure } from "./mesh-progress.ts";
import { numberedText, type NumberedName } from "./numbered-name.ts";
import { retryingWorldImport } from "./replacing-world.ts";
import { smartTrackTurnedText } from "./smart-track-text.ts";

export type NoticeTone = "progress" | "note" | "warn" | "error";

const CAUTIONS: ReadonlySet<string> = new Set([
  REASON.copyCleared,
  REASON.realSetUnread,
  REASON.nothingSnaps,
  REASON.connectorsUnreadHere,
  REASON.vehicleWontRun,
  REASON.planOverPlan,
]);
const FAILURES: ReadonlySet<string> = new Set([
  REASON.failed,
  REASON.connectorsUnread,
  REASON.libraryUnanswered,
  REASON.libraryUnserved,
  REASON.libraryBusy,
]);
export interface NoticeAction {
  readonly label: string;
  readonly name?: string;
  run(eventTimeMs: number): void;
}

export interface Notice {
  readonly id: number;
  readonly tone: NoticeTone;
  readonly text: string;
  readonly action?: NoticeAction;
}

type NoticeSource =
  | "module-update"
  | "model-import"
  | "world-open"
  | "credits"
  | "outcome"
  | "catalog"
  | "part-meshes"
  | "frame"
  | "converted-trains"
  | "smart-track";

interface SourcedNotice extends Notice {
  readonly source: NoticeSource;
}

export interface INotices {
  subscribe(listener: () => void): () => void;
  notices(): ReadonlyArray<Notice>;
  dismiss(id: number): void;
}

function addedText({ file, numbered, recognisedAs }: ModelImportView): string {
  if (recognisedAs !== undefined && recognisedAs !== file)
    return `${file} added as ${recognisedAs}`;
  return numbered === undefined ? `${file} added` : `${file} added as ${numberedText(numbered)}`;
}

function sameNameText({ numbered }: ModelImportView): string {
  return numbered === undefined ? "" : `; the library already has a different ${numbered.name}`;
}

function vehicleIssueText({ report }: ModelImportView): string {
  const issue = report?.vehicleIssue ?? null;
  if (issue === null) return "";
  return report?.vehicleRuns ? `. On the rails, ${issue}` : `. It won't run on the rails: ${issue}`;
}

function realSetUnreadText({ realSetUnread }: ModelImportView): string {
  if (realSetUnread === undefined) return "";
  const { set, reason } = realSetUnread;
  return `. Its Real set check can't read set ${set}'s inventory (${reason}), so it shows no Real set match; the next official set you import tries again`;
}

function statusText(view: ModelImportView): string {
  switch (view.status) {
    case "importing":
      return view.progress === undefined
        ? `Importing ${view.file}…`
        : `Importing ${view.file}… ${view.progress.resolved} of ${view.progress.total} files`;
    case "checking":
      return `${addedText(view)}, checking studs${realSetUnreadText(view)}${vehicleIssueText(view)}`;
    case "placeable":
      return `${addedText(view)}${sameNameText(view)}${realSetUnreadText(view)}${vehicleIssueText(view)}`;
    case "check-failed":
      return `${addedText(view)}, ${view.reason ?? "stud check failed"}${sameNameText(view)}${realSetUnreadText(view)}${vehicleIssueText(view)}`;
    case "refused":
      return BLUEBRICK_MAP_FILE.test(view.file)
        ? `Can't open ${view.file}: ${view.reason ?? reasonText(OFF_GRID)}`
        : `Can't place ${view.file}: ${view.reason ?? reasonText(OFF_GRID)}`;
    case "held":
      return `${view.file} held as layout${view.reason === null ? "" : `: ${view.reason}`}`;
    case "opened":
      return `"${view.file}" opened as a world${view.reason === null ? "" : `: ${view.reason}`}`;
    default: {
      const unhandled: never = view.status;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

const TRY_AGAIN = "Try again";

type OutcomeOffer = "retry-import" | "retry-world";

function outcomeOffer(snapshot: EditorSnapshot, serial: number): OutcomeOffer | null {
  const { importRetry, importRetryOutcome, worldRetry } = snapshot;
  if (worldRetry !== null && worldRetry.outcome === serial) return "retry-world";
  if (importRetry !== null && importRetryOutcome === serial) return "retry-import";
  return null;
}

function openingText({ file, model }: WorldFileOpeningView): string {
  return model === null ? `Opening ${file}…` : `Opening ${file}: reading ${model}…`;
}

const CREDITS_AWAITED = {
  tone: "progress",
  text: "Getting the part credits for the file…",
} as const;

function settled(view: ModelImportView): boolean {
  return view.status !== "importing" && view.status !== "checking";
}

function onlyCountMoved(
  before: ModelImportView | null,
  after: ModelImportView | null,
): after is ModelImportView {
  if (before === null || after === null || before.progress === after.progress) return false;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const field = key as keyof ModelImportView;
    if (field !== "progress" && before[field] !== after[field]) return false;
  }
  return true;
}

function importText(view: ModelImportView): string {
  if (view.outcome !== undefined && settled(view)) return spokenText(view.outcome.text);
  return statusText(view);
}

const STATUSES_SAID_WITH_REPLACED: ReadonlySet<ModelImportStatus> = new Set([
  "checking",
  "check-failed",
]);

export function modelImportText(view: ModelImportView): string {
  const { replaced, numbered, ...unnumbered } = view;
  if (replaced === undefined) return importText(view);
  const replacedLine = replacedText(replaced, numbered);
  return STATUSES_SAID_WITH_REPLACED.has(view.status)
    ? `${statusText(unnumbered)}. ${replacedLine}`
    : replacedLine;
}

function placedCopies(count: number): string {
  return `${count} placed ${count === 1 ? "copy" : "copies"}`;
}

function updatedFileText(numbered: NumberedName | undefined): string {
  return numbered === undefined
    ? "the updated file"
    : `the updated file, listed as ${numberedText(numbered)}`;
}

function updatedModuleText(update: ModuleUpdateView): string {
  const { file, earlierName, earlierAuthor, match } = update;
  const by = earlierAuthor === "" ? earlierName : `${earlierName} by ${earlierAuthor}`;
  switch (match) {
    case "same-file":
      return `${file} is a new version of ${earlierName}.`;
    case "renamed":
      return `${file} is a renamed new version of ${earlierName}.`;
    case "same-name":
      return `${file} is a new version of ${by}.`;
    case "other-author":
      return `${file} is a renamed new version of ${by}.`;
    case "same-title":
      return `${file} has the same title as ${by} on the layout.`;
    case "same-build":
      return `${file} is built like ${earlierName} on the layout.`;
    default: {
      const unhandled: never = match;
      throw new Error(`unhandled module match ${String(unhandled)}`);
    }
  }
}

export function moduleUpdateText(update: ModuleUpdateView): string {
  const { copies, replaced } = update;
  if (replaced === null) return updatedModuleText(update);
  const done = `Updated ${placedCopies(replaced.replaced)} of ${update.earlierName}.`;
  if (replaced.kept.length === 0) return done;
  const left = replaced.kept.map(({ location, reason }) => `the copy ${location}: ${reason}`);
  const again = copies === 0 ? "" : " Clear the way and update again.";
  return `${done} Left as ${replaced.kept.length === 1 ? "it was" : "they were"}: ${left.join("; ")}.${again}`;
}

export function moduleUpdateAction(update: ModuleUpdateView): string {
  return `Update ${placedCopies(update.copies)}`;
}

export function moduleUpdateShown(update: ModuleUpdateView | null): update is ModuleUpdateView {
  return update !== null && !update.dismissed && update.copies > 0;
}

function replacedText(
  { name, replaced, kept }: ReplacedCopiesView,
  numbered: NumberedName | undefined,
): string {
  const done = `Replaced ${placedCopies(replaced)} of ${name} with ${updatedFileText(numbered)}.`;
  if (kept.length === 0) return done;
  const left = kept.map(({ location, reason }) => `the copy ${location}: ${reason}`);
  const them = kept.length === 1 ? "it" : "them";
  return `${done} Left ${kept.length} as ${kept.length === 1 ? "it was" : "they were"}: ${left.join("; ")}. The update stays offered for ${them}.`;
}

export function modelImportWarns(view: ModelImportView): boolean {
  if ((view.replaced?.kept.length ?? 0) > 0) return true;
  if (view.realSetUnread !== undefined) return true;
  if ((view.report?.vehicleIssue ?? null) !== null) return true;
  if (view.replaced === undefined && view.outcome !== undefined && settled(view)) {
    const { tone } = view.outcome.text;
    return tone === "partial" || tone === "refused";
  }
  return (
    view.status === "refused" ||
    view.status === "check-failed" ||
    ((view.status === "held" || view.status === "opened") && view.reason !== null)
  );
}

function subjectsOf({ changes, reasons }: Outcome): ReadonlyArray<Subject> {
  const changed = changes.flatMap((change) => {
    if ("subjects" in change) return change.subjects;
    return change.subject === undefined ? [] : [change.subject];
  });
  return [...changed, ...reasons.flatMap((reason) => reason.subjects)];
}

function reportsImport(outcome: Outcome, view: ModelImportView): boolean {
  return subjectsOf(outcome).some((subject) =>
    view.item === null
      ? subject.name === view.file
      : subject.kind === SUBJECT.catalogItem && subject.id === view.item,
  );
}

export function outcomeTone({ outcome, text }: ReportedOutcome): NoticeTone {
  switch (text.tone) {
    case "done":
      return outcome.reasons.some((reason) => CAUTIONS.has(reason.code)) ? "warn" : "note";
    case "unchanged":
      return "note";
    case "partial":
      return "warn";
    case "refused":
      return outcome.reasons.some((reason) => FAILURES.has(reason.code)) ? "error" : "warn";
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
  private moduleUpdate: ModuleUpdateView | null = null;
  private readOnly = false;
  private openingFile: WorldFileOpeningView | null = null;
  private creditsAwaited = false;
  private catalogError: string | null = null;
  private meshFailure: RequestedMeshFailure | null = null;
  private toldFileError = false;
  private frameRefusal: string | null = null;
  private convertedTrains: EditorSnapshot["convertedTrains"] = null;
  private toldOutcome = 0;
  private shownOutcome = 0;
  private outcomeOffer: OutcomeOffer | null = null;
  private errorBeforeImport = false;
  private smartTrack: boolean | null = null;

  private readonly cancelImport: NoticeAction;
  private readonly partsUndrawn: Record<RequestedMeshFailure, Omit<Notice, "id">>;

  constructor(
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
    @inject(CONFIRMATIONS) private readonly confirmations: IConfirmations,
  ) {
    this.cancelImport = { label: "Cancel", run: () => editor.cancelImport() };
    this.partsUndrawn = {
      unanswered: {
        tone: "warn",
        text: "Some parts aren't fully drawn because they didn't download. Check your connection and try again.",
        action: { label: TRY_AGAIN, run: () => editor.retryMeshes() },
      },
      removed: {
        tone: "warn",
        text: "Some parts aren't fully drawn because this page is out of date. Reload it to get them.",
        action: { label: "Reload", run: () => globalThis.location.reload() },
      },
    };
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
    if (dismissed.source === "outcome") this.errorBeforeImport = false;
    if (dismissed.source === "module-update") this.editor.dismissModuleUpdate();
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
    if (this.errorBeforeImport && tone !== "error" && this.reportsCurrentImport(latest.outcome)) {
      this.errorBeforeImport = false;
      return;
    }
    this.errorBeforeImport = tone === "error" && this.importUnreported();
    this.shownOutcome = latest.serial;
    this.toldFileError = tone === "error" && this.editor.snapshot().fileError !== null;
    this.outcomeOffer = outcomeOffer(this.editor.snapshot(), latest.serial);
    this.show("outcome", { tone, text: spokenText(latest.text), ...this.offeredAction() });
    this.changed();
  }

  private importUnreported(): boolean {
    return this.modelImport !== null && this.modelImport.outcome === undefined;
  }

  private offeredAction(): Pick<Notice, "action"> {
    const offer = this.outcomeOffer;
    if (offer === null) return {};
    const { editor, confirmations } = this;
    switch (offer) {
      case "retry-import":
        return { action: { label: TRY_AGAIN, run: () => void editor.retryImport() } };
      case "retry-world":
        return {
          action: { label: TRY_AGAIN, run: () => retryingWorldImport(editor, confirmations) },
        };
      default: {
        const unhandled: never = offer;
        throw new Error(`unhandled outcome offer ${JSON.stringify(unhandled)}`);
      }
    }
  }

  private refreshOffer(snapshot: EditorSnapshot): void {
    const offer = outcomeOffer(snapshot, this.shownOutcome);
    if (offer === this.outcomeOffer) return;
    this.outcomeOffer = offer;
    const action = this.offeredAction();
    this.shown = this.shown.map((notice) => {
      if (notice.source !== "outcome") return notice;
      const { action: _replaced, ...rest } = notice;
      return { ...rest, ...action };
    });
  }

  private reportsCurrentImport(outcome: Outcome): boolean {
    return this.modelImport !== null && reportsImport(outcome, this.modelImport);
  }

  private notice(snapshot: EditorSnapshot): void {
    const { modelImport, openingFile, catalogError, meshes, frameRefusal, track } = snapshot;
    const before = this.shown;
    const smartTrack = track?.smart ?? this.smartTrack;
    if (this.smartTrack !== null && smartTrack !== null && smartTrack !== this.smartTrack) {
      this.show("smart-track", { tone: "note", text: smartTrackTurnedText(smartTrack) });
    }
    this.smartTrack = smartTrack;
    if (openingFile !== this.openingFile) {
      if (openingFile !== null && this.openingFile === null) {
        this.errorBeforeImport = false;
        this.show("outcome", null);
      }
      const sameFile = openingFile !== null && openingFile.file === this.openingFile?.file;
      this.openingFile = openingFile;
      if (sameFile) this.retext("world-open", openingText(openingFile));
      else {
        this.show(
          "world-open",
          openingFile === null ? null : { tone: "progress", text: openingText(openingFile) },
        );
      }
    }
    if (snapshot.creditsAwaited !== this.creditsAwaited) {
      this.creditsAwaited = snapshot.creditsAwaited;
      this.show("credits", this.creditsAwaited ? CREDITS_AWAITED : null);
    }
    if (modelImport !== this.modelImport) {
      const shownBefore = this.modelImport;
      const started =
        modelImport?.status === "importing" &&
        (this.modelImport?.status !== "importing" || this.modelImport.file !== modelImport.file);
      this.modelImport = modelImport;
      const progress = modelImport !== null && !settled(modelImport);
      const cancellable = modelImport?.status === "importing";
      if (started) {
        this.errorBeforeImport = false;
        this.show("outcome", null);
      }
      if (onlyCountMoved(shownBefore, modelImport)) {
        this.retext("model-import", modelImportText(modelImport));
      } else {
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
    }
    if (this.toldFileError && snapshot.fileError === null) {
      this.toldFileError = false;
      this.show("outcome", null);
    }
    if (catalogError !== this.catalogError) {
      this.catalogError = catalogError;
      this.show("catalog", catalogError === null ? null : { tone: "error", text: catalogError });
    }
    if (meshes.requestedMeshFailure !== this.meshFailure) {
      this.meshFailure = meshes.requestedMeshFailure;
      this.show(
        "part-meshes",
        this.meshFailure === null ? null : this.partsUndrawn[this.meshFailure],
      );
    }
    if (snapshot.convertedTrains !== this.convertedTrains) {
      this.convertedTrains = snapshot.convertedTrains;
      this.show(
        "converted-trains",
        this.convertedTrains === null ? null : { tone: "warn", text: this.convertedTrains.text },
      );
    }
    if (frameRefusal !== this.frameRefusal) {
      this.frameRefusal = frameRefusal;
      this.show("frame", frameRefusal === null ? null : { tone: "warn", text: frameRefusal });
    }
    this.refreshOffer(snapshot);
    this.refreshModuleUpdate(this.editor.moduleUpdate, snapshot.readOnly);
    if (this.shown !== before) this.changed();
  }

  private refreshModuleUpdate(update: ModuleUpdateView | null, readOnly: boolean): void {
    if (update === this.moduleUpdate && readOnly === this.readOnly) return;
    this.moduleUpdate = update;
    this.readOnly = readOnly;
    const { editor } = this;
    if (
      update?.replaced?.kept.length === 0 &&
      this.shownOutcome === editor.snapshot().modelImport?.outcome?.serial
    ) {
      this.show("outcome", null);
    }
    this.show(
      "module-update",
      moduleUpdateShown(update) && !readOnly
        ? {
            tone: update.replaced !== null && update.replaced.kept.length > 0 ? "warn" : "note",
            text: moduleUpdateText(update),
            action: {
              label: moduleUpdateAction(update),
              name: "update-placed-copies",
              run: (eventTimeMs) => editor.replacePlacedCopies(update.item, eventTimeMs),
            },
          }
        : null,
    );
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

  private retext(source: NoticeSource, text: string): void {
    const shown = this.shown.find((notice) => notice.source === source);
    if (shown === undefined || shown.text === text) return;
    this.shown = this.shown.map((notice) => (notice === shown ? { ...notice, text } : notice));
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
