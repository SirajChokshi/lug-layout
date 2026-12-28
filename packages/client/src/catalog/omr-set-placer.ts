import { contentSha256 } from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IEditor } from "../edit/editor.ts";
import { errorText } from "../edit/error-text.ts";
import { EDITOR, SET_FILE_FETCH } from "../tokens.ts";
import { importRefusal, importTransient } from "./library-part-placer.ts";
import { omrModelTitle, type OmrModelView, type OmrSetView } from "./omr-set-index.ts";
import { transientStatus } from "./pinned-source.ts";

export interface OmrPlacementRefusal {
  readonly file: string;
  readonly reason: string;
  readonly transient: boolean;
}

export interface OmrPlacementView {
  readonly pending: string | null;
  readonly refused: OmrPlacementRefusal | null;
}

interface Undownloaded {
  readonly reason: string;
  readonly transient: boolean;
}

export interface IOmrSetPlacer {
  view(): OmrPlacementView;
  subscribe(listener: () => void): () => void;
  warm(): void;
  place(set: OmrSetView, model: OmrModelView): Promise<string | null>;
}

async function pinnedBytes(
  model: OmrModelView,
  fetchUrl: (url: string) => Promise<Response>,
): Promise<Uint8Array | Undownloaded> {
  let response: Response;
  let bytes: Uint8Array;
  try {
    response = await fetchUrl(model.url);
    bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : new Uint8Array();
  } catch (error) {
    return {
      reason: `its LDraw model couldn't be downloaded: ${errorText(error)}`,
      transient: true,
    };
  }
  if (!response.ok) {
    return {
      reason: `its LDraw model couldn't be downloaded (HTTP ${response.status})`,
      transient: transientStatus(response.status),
    };
  }
  const pinned = bytes.length === model.bytes && (await contentSha256(bytes)) === model.sha256;
  if (pinned) return bytes;
  return {
    reason: `the downloaded ${model.file} isn't the file its SHA-256 pins`,
    transient: false,
  };
}

@injectable()
export class OmrSetPlacer implements IOmrSetPlacer {
  private readonly listeners = new Set<() => void>();
  private state: OmrPlacementView = { pending: null, refused: null };

  constructor(
    @inject(SET_FILE_FETCH) private readonly fetchUrl: (url: string) => Promise<Response>,
    @inject(EDITOR)
    private readonly editor: Pick<
      IEditor,
      | "importModelFile"
      | "snapshot"
      | "chooseItem"
      | "keyboardPickNow"
      | "warmModelImports"
      | "loadingPick"
      | "failLoadingPick"
    >,
  ) {}

  view(): OmrPlacementView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  warm(): void {
    this.editor.warmModelImports("library");
  }

  async place(set: OmrSetView, model: OmrModelView): Promise<string | null> {
    if (this.state.pending !== null) return null;
    if (this.editor.snapshot().catalog.some((item) => item.id === model.item)) {
      this.editor.chooseItem(model.item);
      return model.item;
    }
    this.set({ pending: model.file, refused: null });
    const fromKeyboard = this.editor.keyboardPickNow();
    const pick = this.editor.loadingPick(omrModelTitle(set, model));
    const bytes = await pinnedBytes(model, this.fetchUrl).catch((error: unknown) => {
      this.editor.failLoadingPick(pick);
      throw error;
    });
    const name = `${omrModelTitle(set, model)}.mpd`;
    const downloaded = bytes instanceof Uint8Array;
    if (!downloaded) this.editor.failLoadingPick(pick);
    const placed =
      downloaded && (await this.editor.importModelFile({ name, bytes }, fromKeyboard, pick));
    const refused: OmrPlacementRefusal = downloaded
      ? {
          file: model.file,
          reason: importRefusal(this.editor, name),
          transient: importTransient(this.editor, name),
        }
      : { file: model.file, ...bytes };
    this.set({ pending: null, refused: placed ? null : refused });
    return placed ? model.item : null;
  }

  private set(next: OmrPlacementView): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
