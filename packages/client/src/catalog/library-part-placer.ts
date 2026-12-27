import { inject, injectable } from "inversify";
import type { IEditor } from "../edit/editor.ts";
import { partItemId } from "../edit/placeable.ts";
import type { ModelFileInput } from "../edit/world-session.ts";
import { EDITOR } from "../tokens.ts";
import type { LibraryPartView } from "./library-part-index.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import { libraryPartBytes } from "./library-part-file.ts";
import { colorDisplayName } from "./palette-index.ts";
import { OFF_GRID, type CatalogColorView } from "./placeable-catalog.ts";

interface LibraryPlacementTarget {
  readonly part: string;
  readonly color: number;
}

interface LibraryPlacementRefusal extends LibraryPlacementTarget {
  readonly reason: string;
  readonly transient: boolean;
}

export interface LibraryPlacementView {
  readonly pending: LibraryPlacementTarget | null;
  readonly refused: LibraryPlacementRefusal | null;
}

export interface ILibraryPartPlacer {
  view(): LibraryPlacementView;
  subscribe(listener: () => void): () => void;
  prepare(part: LibraryPartView, color: CatalogColorView): void;
  warm(): void;
  place(part: LibraryPartView, color: CatalogColorView): Promise<string | null>;
}

const LDRAW_NAMESPACE = "ldraw:";
const UNREADABLE_REFUSAL = "it could not be imported";

export const UNSEATED_REASON = reasonText(OFF_GRID);

export function importRefusal(editor: Pick<IEditor, "snapshot">, fileName: string): string {
  const { modelImport, fileError } = editor.snapshot();
  if (modelImport?.file === fileName) {
    const detail = modelImport.outcome?.text.detail ?? null;
    if (importTransient(editor, fileName) && detail !== null) return detail;
    if (modelImport.reason !== null) return modelImport.reason;
  }
  return fileError ?? UNREADABLE_REFUSAL;
}

export function importTransient(editor: Pick<IEditor, "snapshot">, fileName: string): boolean {
  return editor.snapshot().importRetry?.includes(fileName) ?? false;
}

export function libraryPartItem(partId: string, color: number): string {
  return partItemId(`${LDRAW_NAMESPACE}${partId}`, color);
}

export function libraryPartFile(
  part: Pick<LibraryPartView, "id" | "title">,
  color: CatalogColorView,
): ModelFileInput {
  return {
    name: `${part.id} ${part.title} in ${colorDisplayName(color.name)}.ldr`,
    bytes: libraryPartBytes(part.id, color.code),
  };
}

@injectable()
export class LibraryPartPlacer implements ILibraryPartPlacer {
  private readonly listeners = new Set<() => void>();
  private state: LibraryPlacementView = { pending: null, refused: null };

  constructor(
    @inject(EDITOR)
    private readonly editor: Pick<
      IEditor,
      "pickLibraryModel" | "prepareModelFile" | "warmModelImports"
    >,
  ) {}

  warm(): void {
    this.editor.warmModelImports("library");
  }

  prepare(part: LibraryPartView, color: CatalogColorView): void {
    this.editor.prepareModelFile(libraryPartFile(part, color));
  }

  view(): LibraryPlacementView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async place(part: LibraryPartView, color: CatalogColorView): Promise<string | null> {
    if (this.state.pending !== null) return null;
    const target = { part: part.id, color: color.code };
    const file = libraryPartFile(part, color);
    this.set({ pending: target, refused: null });
    const outcome = await this.editor.pickLibraryModel(file);
    this.set({
      pending: null,
      refused:
        outcome.kind === "refused"
          ? { ...target, reason: outcome.reason, transient: outcome.retry !== undefined }
          : null,
    });
    return outcome.kind === "added" ? outcome.item : null;
  }

  private set(next: LibraryPlacementView): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
