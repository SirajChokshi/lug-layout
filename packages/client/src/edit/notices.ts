import { inject, injectable } from "inversify";
import { NO_LATTICE_REASON } from "../catalog/placeable-catalog.ts";
import { EDITOR } from "../tokens.ts";
import type {
  EditorSnapshot,
  IEditor,
  ModelImportStatus,
  ModelImportView,
  ReplacedCopiesView,
  ReplaceOfferView,
} from "./editor.ts";
import { numberedText, type NumberedName } from "./numbered-name.ts";
import { smartTrackTurnedText } from "./smart-track-text.ts";

export type NoticeTone = "progress" | "note" | "warn" | "error";

export interface Notice {
  readonly id: number;
  readonly tone: NoticeTone;
  readonly text: string;
}

type NoticeSource =
  | "model-import"
  | "catalog"
  | "file"
  | "file-note"
  | "frame"
  | "load"
  | "unloaded"
  | "smart-track";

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

const STATUSES_SAID_WITH_REPLACED: ReadonlySet<ModelImportStatus> = new Set([
  "checking",
  "check-failed",
]);

export function modelImportText(view: ModelImportView): string {
  const { replaced, numbered, ...unnumbered } = view;
  if (replaced === undefined) return importStatusText(view);
  const replacedLine = replacedText(replaced, numbered);
  return STATUSES_SAID_WITH_REPLACED.has(view.status)
    ? `${importStatusText(unnumbered)}. ${replacedLine}`
    : replacedLine;
}

function importStatusText(view: ModelImportView): string {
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
    case "opened":
      return `"${view.file}" opened${view.reason === null ? "" : `: ${view.reason}`}`;
    default: {
      const unhandled: never = view.status;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function placedCopies(count: number): string {
  return `${count} placed ${count === 1 ? "copy" : "copies"}`;
}

export function replaceOfferText({ name, copies, authorStated }: ReplaceOfferView): string {
  return `Replace ${placedCopies(copies)} of ${name}${authorStated ? "" : " (author not stated)"}`;
}

function updatedFileText(numbered: NumberedName | undefined): string {
  return numbered === undefined
    ? "the updated file"
    : `the updated file, listed as ${numberedText(numbered)}`;
}

function replacedText(
  { name, replaced, kept }: ReplacedCopiesView,
  numbered: NumberedName | undefined,
): string {
  const done = `Replaced ${placedCopies(replaced)} of ${name} with ${updatedFileText(numbered)}.`;
  if (kept.length === 0) return done;
  const left = kept.map(({ label, x, z, reason }) => `${label} at x ${x}, z ${z}: ${reason}`);
  return `${done} Left ${kept.length} as ${kept.length === 1 ? "it was" : "they were"}: ${left.join("; ")}.`;
}

export function modelImportWarns(view: ModelImportView): boolean {
  return (
    (view.replaced?.kept.length ?? 0) > 0 ||
    view.status === "refused" ||
    view.status === "check-failed" ||
    ((view.status === "held" || view.status === "opened") && view.reason !== null)
  );
}

function modelImportTone(view: ModelImportView): NoticeTone {
  if (modelImportWarns(view)) return "warn";
  return view.status === "importing" || view.status === "checking" ? "progress" : "note";
}

@injectable()
export class NoticeService implements INotices {
  private readonly listeners = new Set<() => void>();
  private shown: ReadonlyArray<SourcedNotice> = [];
  private serial = 0;
  private modelImport: ModelImportView | null = null;
  private catalogError: string | null = null;
  private fileError: string | null = null;
  private fileNote: string | null = null;
  private frameRefusal: string | null = null;
  private loadNote: string | null = null;
  private unloadedNote: string | null = null;
  private smartTrack: boolean | null = null;

  constructor(@inject(EDITOR) editor: IEditor) {
    editor.subscribe(() => this.notice(editor.snapshot()));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notices(): ReadonlyArray<Notice> {
    return this.shown;
  }

  dismiss(id: number): void {
    if (!this.shown.some((notice) => notice.id === id)) return;
    this.shown = this.shown.filter((notice) => notice.id !== id);
    this.changed();
  }

  private notice({
    modelImport,
    catalogError,
    fileError,
    fileNote,
    frameRefusal,
    loadNote,
    unloadedNote,
    opening,
    track,
  }: EditorSnapshot): void {
    const before = this.shown;
    const smartTrack = track?.smart ?? this.smartTrack;
    if (this.smartTrack !== null && smartTrack !== null && smartTrack !== this.smartTrack) {
      this.show("smart-track", { tone: "note", text: smartTrackTurnedText(smartTrack) });
    }
    this.smartTrack = smartTrack;
    if (modelImport !== this.modelImport) {
      this.modelImport = modelImport;
      this.show(
        "model-import",
        modelImport && { tone: modelImportTone(modelImport), text: modelImportText(modelImport) },
      );
    }
    if (catalogError !== this.catalogError) {
      this.catalogError = catalogError;
      this.show("catalog", catalogError === null ? null : { tone: "error", text: catalogError });
    }
    if (fileError !== this.fileError) {
      this.fileError = fileError;
      this.show("file", fileError === null ? null : { tone: "error", text: fileError });
    }
    if (fileNote !== this.fileNote) {
      this.fileNote = fileNote;
      this.show("file-note", fileNote === null ? null : { tone: "note", text: fileNote });
    }
    if (frameRefusal !== this.frameRefusal) {
      this.frameRefusal = frameRefusal;
      this.show("frame", frameRefusal === null ? null : { tone: "warn", text: frameRefusal });
    }
    if (loadNote !== this.loadNote) {
      this.loadNote = loadNote;
      this.show("load", loadNote === null ? null : { tone: "note", text: loadNote });
    }
    const unloaded = opening === null ? unloadedNote : null;
    if (unloaded !== this.unloadedNote) {
      this.unloadedNote = unloaded;
      this.show("unloaded", unloaded === null ? null : { tone: "warn", text: unloaded });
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
