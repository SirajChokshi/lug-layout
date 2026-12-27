import {
  CLUB_LIBRARY_VERSION,
  type ClubEntry,
  type ClubLibraryRecord,
} from "@brr/schema/club-library";
import { issueText } from "@brr/schema/decode";
import { CLUB_LIBRARY_REPOSITORY, contentSha256, type IClubLibraryRepository } from "@brr/storage";
import { inject, injectable } from "inversify";
import { folderModelsInTurns, type FolderFile } from "./folder-models.ts";

export interface ClubFolderFile {
  readonly path: string;
  read(): Promise<Uint8Array>;
}

export interface ClubItem extends ClubEntry {
  readonly folder: string;
  readonly name: string;
}

export interface ClubLibraryView {
  readonly folder: string | null;
  readonly items: ReadonlyArray<ClubItem>;
  readonly problem: string | null;
}

export interface ClubPick {
  readonly name: string;
  readonly sha256: string;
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
  seen(path: string, sha256: string): Promise<void>;
  refuse(problem: string): void;
}

const MODEL = /\.(?:ldr|mpd|io)$/iu;
const KIT = /\.(?:brr|brrplan)\.zip$/iu;
const LDRAW = /\.(?:ldr|mpd|dat)$/iu;
const AUTHOR = /^\s*0\s+Author:\s*(.+?)\s*$/imu;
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

function changed(before: ClubEntry | undefined, sha256: string): boolean {
  if (before === undefined) return false;
  return before.sha256 === sha256 ? before.updated : true;
}

function importName(path: string): string {
  const folder = directoryOf(path);
  const name = basenameOf(path);
  return folder === "" ? name : `${folder.replaceAll("/", " - ")} - ${name}`;
}

function itemsOf(record: ClubLibraryRecord): ReadonlyArray<ClubItem> {
  return record.entries.map((entry) => ({
    ...entry,
    folder: directoryOf(entry.path),
    name: basenameOf(entry.path),
  }));
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface FolderRead {
  readonly files: ReadonlyArray<FolderFile>;
  readonly unread: ReadonlySet<string>;
}

const NAMED_UNREAD = 3;
const UNREAD_BYTES = new Uint8Array();

function unreadProblem(folder: string, unread: ReadonlySet<string>): string | null {
  if (unread.size === 0) return null;
  const named = [...unread].slice(0, NAMED_UNREAD).join(", ");
  const more = unread.size - NAMED_UNREAD;
  const what = more > 0 ? `${named} and ${String(more)} more` : named;
  const [them, are] = unread.size === 1 ? ["it", "it's"] : ["them", "they're"];
  return `${what} couldn't be read, so models that need ${them} are missing or as they were last read; check ${are} on this device, then read ${folder} again`;
}

async function readFolder(files: ReadonlyArray<ClubFolderFile>): Promise<FolderRead> {
  const kept = files
    .map((file) => ({ ...file, path: file.path.replaceAll("\\", "/") }))
    .filter(
      (file) =>
        !hidden(file.path) &&
        (LDRAW.test(file.path) || KIT.test(file.path) || MODEL.test(file.path)),
    );
  const inOrder = kept.toSorted((a, b) => a.path.localeCompare(b.path, "en"));
  const read = await Promise.allSettled(inOrder.map((file) => file.read()));
  const unread = new Set<string>();
  const settled = inOrder.map(({ path }, at) => {
    const result = read[at];
    if (result?.status === "fulfilled") return { path, bytes: result.value };
    unread.add(path);
    return { path, bytes: UNREAD_BYTES };
  });
  return { files: settled, unread };
}

@injectable()
export class ClubLibraryService implements IClubLibrary {
  private readonly listeners = new Set<() => void>();
  private stored: ClubLibraryRecord | null = null;
  private state = EMPTY;
  private loading: Promise<void> | null = null;
  private queue: Promise<void> = Promise.resolve();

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
    return this.serially(async () => {
      await this.load();
      const saved = await this.repository.read();
      if (saved.ok) this.stored = saved.value;
      const { files: read, unread } = await readFolder(files);
      const models = await folderModelsInTurns(read, nextTurn);
      const problem = unreadProblem(folder, unread);
      const before =
        this.stored?.folder === folder
          ? new Map(this.stored.entries.map((entry) => [entry.path, entry]))
          : new Map<string, ClubEntry>();
      const bytes = new Map<string, Uint8Array>();
      const entries: ClubEntry[] = [];
      for (const file of read) {
        const kind = kindOf(file.path);
        if (kind === null) continue;
        const built = models.get(file.path);
        if (unread.has(file.path) || built?.linked.some((path) => unread.has(path))) {
          const last = before.get(file.path);
          const kept = last && (await this.repository.bytes(last.sha256));
          if (!last || !kept) continue;
          bytes.set(last.sha256, kept);
          entries.push(last);
          continue;
        }
        const model = built?.bytes ?? file.bytes;
        const sha256 = await contentSha256(model);
        bytes.set(sha256, model);
        entries.push({
          path: file.path,
          kind,
          sha256,
          author: LDRAW.test(file.path) ? authorOf(file.bytes) : null,
          updated: changed(before.get(file.path), sha256),
        });
      }
      if (entries.length === 0) {
        this.publish(
          this.stored,
          problem ?? `${folder} holds no model files (.ldr, .mpd, .io) or kits (.brr.zip)`,
        );
        return;
      }
      const record: ClubLibraryRecord = { version: CLUB_LIBRARY_VERSION, folder, entries };
      await this.repository.write(record, bytes);
      this.publish(record, problem);
    });
  }

  pick(path: string): Promise<ClubPick | null> {
    return this.serially(() => this.picked(path));
  }

  private async picked(path: string): Promise<ClubPick | null> {
    const record = this.stored;
    const entry = record?.entries.find((candidate) => candidate.path === path);
    if (record === null || entry === undefined) return null;
    const bytes = await this.repository.bytes(entry.sha256);
    if (bytes === null) {
      this.publish(record, `${entry.path} is no longer stored; read ${record.folder} again`);
      return null;
    }
    return { name: importName(path), sha256: entry.sha256, bytes, kind: entry.kind };
  }

  seen(path: string, sha256: string): Promise<void> {
    return this.serially(async () => {
      const record = this.stored;
      if (record === null) return;
      const seen = await this.repository.markSeen(record.folder, path, sha256);
      if (!seen.ok) {
        this.publish(
          this.stored,
          `the saved club library can't be read: ${issueText(seen.issues)}`,
        );
        return;
      }
      this.publish(seen.value, null);
    });
  }

  refuse(problem: string): void {
    this.publish(this.stored, problem);
  }

  close(): Promise<void> {
    return this.serially(async () => {
      await this.load();
      await this.repository.clear();
      this.publish(null, null);
    });
  }

  private serially<T>(step: () => Promise<T>): Promise<T> {
    const run = this.queue.then(step);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run.catch((error: unknown): never => {
      this.publish(this.stored, error instanceof Error ? error.message : String(error));
      throw error;
    });
  }

  private async guard(step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.publish(this.stored, error instanceof Error ? error.message : String(error));
    }
  }

  private publish(record: ClubLibraryRecord | null, problem: string | null): void {
    this.stored = record;
    this.state =
      record === null
        ? { ...EMPTY, problem }
        : { folder: record.folder, items: itemsOf(record), problem };
    for (const listener of this.listeners) listener();
  }
}
