import { assetUnanswered } from "@brr/catalog/asset-response-error";
import {
  ConnectorRecords,
  loadedConnectors,
  type ConnectorLoad,
} from "@brr/catalog/connector-records";
import {
  LIBRARY_CONNECTORS_INDEX_FILE,
  LibraryConnectorsIndex,
  LibraryConnectorsPack,
  type LibraryConnectorsIndexRef,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow, issueText } from "@brr/schema/decode";
import { sameSource, type FetchFunction, type MirrorSource } from "./ldraw-mirror.ts";
import type { PartConnectorSource } from "./model-import.ts";
import { VerifiedFiles, type IByteCache, type RecordStats } from "./verified-files.ts";

const SHORT_SHA256 = 12;
const MODEL_FILE = /\.(ldr|mpd)$/iu;

export interface LibraryConnectorOptions {
  readonly source: MirrorSource;
  readonly sectionVocabulary: string;
}

type Opened =
  | {
      readonly kind: "open";
      readonly index: LibraryConnectorsIndex;
      readonly records: ConnectorRecords;
    }
  | { readonly kind: "unreadable"; readonly reason: string; readonly unread?: boolean };

function json(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refused(reason: string, unread = false): ConnectorLoad {
  return { kind: "refused", reason, ...(unread ? { unread } : {}) };
}

function described(source: MirrorSource): string {
  return `${source.repo}@${source.commit}/${source.root}`;
}

export class LibraryConnectorStore {
  readonly key: string;
  private readonly files: VerifiedFiles;
  private opened: Promise<Opened> | null = null;
  private readonly packs = new Map<string, Promise<LibraryConnectorsPack | null>>();

  constructor(
    baseUrl: string,
    private readonly pin: LibraryConnectorsIndexRef,
    fetchUrl: FetchFunction,
    cache: IByteCache,
  ) {
    this.key = pin.sha256;
    this.files = new VerifiedFiles(baseUrl, fetchUrl, cache);
  }

  source(options: LibraryConnectorOptions): PartConnectorSource {
    return { read: (partId) => this.read(partId, options) };
  }

  stats(): RecordStats {
    return this.files.stats();
  }

  private get label(): string {
    return `the pinned library's connector records (index ${this.pin.sha256.slice(0, SHORT_SHA256)})`;
  }

  private async read(partId: string, options: LibraryConnectorOptions): Promise<ConnectorLoad> {
    const loading = (this.opened ??= this.open().catch((error: unknown): Opened => ({
      kind: "unreadable",
      reason: messageOf(error),
      unread: assetUnanswered(error),
    })));
    const opened = await loading;
    if (opened.kind === "unreadable") {
      if (this.opened === loading) this.opened = null;
      return refused(`${this.label} can't be read: ${opened.reason}`, opened.unread);
    }
    const { index, records } = opened;
    if (!sameSource(index.ldraw, options.source)) {
      return refused(
        `${this.label} were computed from ${described(index.ldraw)}, not the import's ${described(options.source)}`,
      );
    }
    if (index.sectionVocabulary !== options.sectionVocabulary) {
      return refused(
        `${this.label} were inferred with section vocabulary ${index.sectionVocabulary}, not ${options.sectionVocabulary}`,
      );
    }
    try {
      const packed = await this.packed(index, partId);
      if (packed !== null) return packed;
      if (MODEL_FILE.test(partId)) return { kind: "unlisted" };
      return await records.read(partId);
    } catch (error) {
      if (this.opened === loading) this.opened = null;
      return refused(
        `its record in ${this.label} can't be read: ${messageOf(error)}`,
        assetUnanswered(error),
      );
    }
  }

  private async packed(
    index: LibraryConnectorsIndex,
    partId: string,
  ): Promise<ConnectorLoad | null> {
    const holding = (index.packs ?? []).filter(({ parts }) => parts.includes(partId));
    if (holding.length > 1 && !holding.some(({ file }) => this.packs.has(file))) {
      for (const { file } of holding) {
        if (await this.files.restore(file)) {
          this.pack(file);
          break;
        }
      }
    }
    const ref =
      holding.find(({ file }) => this.packs.has(file)) ??
      holding.toSorted((a, b) => a.parts.length - b.parts.length)[0];
    if (ref === undefined) return null;
    const records = (await this.pack(ref.file))?.parts[partId];
    return records === undefined
      ? null
      : loadedConnectors(partId, records, index.sectionVocabulary);
  }

  private pack(file: string): Promise<LibraryConnectorsPack | null> {
    let loading = this.packs.get(file);
    if (loading === undefined) {
      loading = this.files
        .addressed(file)
        .then((bytes) => decodedOrThrow(decode(LibraryConnectorsPack, json(bytes)), file))
        .catch(() => {
          this.packs.delete(file);
          return null;
        });
      this.packs.set(file, loading);
    }
    return loading;
  }

  private async open(): Promise<Opened> {
    if (this.pin.file !== LIBRARY_CONNECTORS_INDEX_FILE) {
      return { kind: "unreadable", reason: `the pin names ${this.pin.file}` };
    }
    const bytes = await this.files.pinned(this.pin.file, this.pin.sha256);
    if (bytes === null) {
      return { kind: "unreadable", reason: "the served index differs from its pinned SHA-256" };
    }
    const decoded = decode(LibraryConnectorsIndex, json(bytes), LIBRARY_CONNECTORS_INDEX_FILE);
    if (!decoded.ok) return { kind: "unreadable", reason: issueText(decoded.issues) };
    const index = decoded.value;
    const records = new ConnectorRecords(
      async (path) => json(await this.files.addressed(path)),
      { connectivity: index.connectivity.file, connectors: index.connectors.file },
      index.sectionVocabulary,
    );
    return { kind: "open", index, records };
  }
}

export class BundleThenLibraryConnectors implements PartConnectorSource {
  constructor(
    private readonly bundle: PartConnectorSource,
    private readonly library: PartConnectorSource,
  ) {}

  async read(partId: string): Promise<ConnectorLoad> {
    const loaded = await this.bundle.read(partId);
    return loaded.kind === "unlisted" ? this.library.read(partId) : loaded;
  }
}
