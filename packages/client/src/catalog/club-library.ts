import {
  CLUB_LIBRARY_VERSION,
  type ClubEntry,
  type ClubLibraryRecord,
} from "@brr/schema/club-library";
import { issueText } from "@brr/schema/decode";
import {
  CLUB_LIBRARY_REPOSITORY,
  contentSha256,
  type IClubLibraryRepository,
  type StoredClubLibrary,
} from "@brr/storage";
import { inject, injectable } from "inversify";
import { folderModels, type FolderFile } from "./folder-models.ts";

export interface ClubFolderFile {
  readonly path: string;
  read(): Promise<Uint8Array>;
}

export interface ClubItem extends ClubEntry {
  readonly folder: string;
  readonly name: string;
  readonly author: string | null;
}

export interface ClubLibraryView {
  readonly folder: string | null;
  readonly items: ReadonlyArray<ClubItem>;
  readonly problem: string | null;
}

export interface ClubPick {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly kind: ClubEntry["kind"];
}

export interface IClubLibrary {
  subscribe(listener: () => void): () => void;
  view(): ClubLibraryView;
  load(): Promise<void>;
  open(folder: string, files: ReadonlyArray<ClubFolderFile>): Promise<void>;
  pick(path: string): Promise<ClubPick | null>;
  close(): Promise<void>;
}

const MODEL = /\.(?:ldr|mpd|io)$/iu;
const KIT = /\.(?:brr|brrplan)\.zip$/iu;
const LDRAW = /\.(?:ldr|mpd|dat)$/iu;
const AUTHOR = /^\s*0\s+Author:\s*(.+?)\s*$/imu;
const EARLIER_KEPT = 8;
const EMPTY: ClubLibraryView = { folder: null, items: [], problem: null };

function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function directoryOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function hidden(path: string): boolean {
  return path.split("/").some((part) => part.startsWith(".") || part === "__MACOSX");
}

function authorOf(bytes: Uint8Array): string | null {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 4096));
  return AUTHOR.exec(head)?.[1] ?? null;
}

function kindOf(path: string): ClubEntry["kind"] | null {
  if (MODEL.test(path)) return "model";
  return KIT.test(path) ? "kit" : null;
}

function earlierOf(
  before: ClubEntry | undefined,
  sha256: string,
): Pick<ClubEntry, "earlier" | "updated"> {
  if (before === undefined) return { earlier: [], updated: false };
  if (before.sha256 === sha256) return { earlier: before.earlier, updated: before.updated };
  return {
    earlier: [before.sha256, ...before.earlier.filter((sha) => sha !== sha256)].slice(
      0,
      EARLIER_KEPT,
    ),
    updated: true,
  };
}

function itemsOf({ record, bytes }: StoredClubLibrary): ReadonlyArray<ClubItem> {
  const originals = new Map(record.files.map((file) => [file.path, file.sha256]));
  return record.entries.map((entry) => {
    const original = bytes.get(originals.get(entry.path) ?? entry.sha256);
    return {
      ...entry,
      folder: directoryOf(entry.path),
      name: basenameOf(entry.path),
      author:
        original === undefined || entry.kind === "kit" || /\.io$/iu.test(entry.path)
          ? null
          : authorOf(original),
    };
  });
}

async function readFolder(
  files: ReadonlyArray<ClubFolderFile>,
): Promise<ReadonlyArray<FolderFile>> {
  const kept = files
    .map((file) => ({ ...file, path: file.path.replaceAll("\\", "/") }))
    .filter(
      (file) =>
        !hidden(file.path) &&
        (LDRAW.test(file.path) || KIT.test(file.path) || MODEL.test(file.path)),
    );
  return Promise.all(kept.map(async (file) => ({ path: file.path, bytes: await file.read() })));
}

@injectable()
export class ClubLibraryService implements IClubLibrary {
  private readonly listeners = new Set<() => void>();
  private stored: StoredClubLibrary | null = null;
  private state = EMPTY;
  private loading: Promise<void> | null = null;

  constructor(
    @inject(CLUB_LIBRARY_REPOSITORY) private readonly repository: IClubLibraryRepository,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  view(): ClubLibraryView {
    return this.state;
  }

  load(): Promise<void> {
    this.loading ??= this.guard(async () => {
      const stored = await this.repository.read();
      if (!stored.ok) {
        this.publish(null, `the saved club library can't be read: ${issueText(stored.issues)}`);
        return;
      }
      this.publish(stored.value, null);
    });
    return this.loading;
  }

  open(folder: string, files: ReadonlyArray<ClubFolderFile>): Promise<void> {
    return this.guard(async () => {
      await this.load();
      const read = await readFolder(files);
      const models = folderModels(read);
      const before =
        this.stored?.record.folder === folder
          ? new Map(this.stored.record.entries.map((entry) => [entry.path, entry]))
          : new Map<string, ClubEntry>();
      const bytes = new Map<string, Uint8Array>();
      const keep = async (data: Uint8Array): Promise<string> => {
        const sha256 = await contentSha256(data);
        bytes.set(sha256, data);
        return sha256;
      };
      const originals: Array<{ path: string; sha256: string }> = [];
      const entries: ClubEntry[] = [];
      for (const file of read.toSorted((a, b) => a.path.localeCompare(b.path, "en"))) {
        const original = await keep(file.bytes);
        originals.push({ path: file.path, sha256: original });
        const kind = kindOf(file.path);
        if (kind === null) continue;
        const sha256 = await keep(models.get(file.path)?.bytes ?? file.bytes);
        entries.push({
          path: file.path,
          kind,
          sha256,
          ...earlierOf(before.get(file.path), sha256),
        });
      }
      if (entries.length === 0) {
        this.publish(
          this.stored,
          `${folder} holds no model files (.ldr, .mpd, .io) or kits (.brr.zip)`,
        );
        return;
      }
      const record: ClubLibraryRecord = {
        version: CLUB_LIBRARY_VERSION,
        folder,
        entries,
        files: originals,
      };
      const library = { record, bytes };
      await this.repository.write(library);
      this.publish(library, null);
    });
  }

  async pick(path: string): Promise<ClubPick | null> {
    const library = this.stored;
    const entry = library?.record.entries.find((candidate) => candidate.path === path);
    const bytes = entry === undefined ? undefined : library?.bytes.get(entry.sha256);
    if (library === undefined || library === null || entry === undefined || bytes === undefined) {
      return null;
    }
    if (entry.updated) {
      const record: ClubLibraryRecord = {
        ...library.record,
        entries: library.record.entries.map((other) =>
          other.path === path ? { ...other, updated: false } : other,
        ),
      };
      const seen = { record, bytes: library.bytes };
      this.publish(seen, null);
      await this.repository.write(seen);
    }
    return { name: basenameOf(path), bytes, kind: entry.kind };
  }

  close(): Promise<void> {
    return this.guard(async () => {
      await this.repository.clear();
      this.publish(null, null);
    });
  }

  private async guard(step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.publish(this.stored, error instanceof Error ? error.message : String(error));
    }
  }

  private publish(library: StoredClubLibrary | null, problem: string | null): void {
    this.stored = library;
    this.state =
      library === null
        ? { ...EMPTY, problem }
        : { folder: library.record.folder, items: itemsOf(library), problem };
    for (const listener of this.listeners) listener();
  }
}
