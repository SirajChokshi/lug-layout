import { inject, injectable } from "inversify";
import type { IEditor } from "../edit/editor.ts";
import { EDITOR } from "../tokens.ts";
import { pinnedBytes } from "./omr-set-placer.ts";
import { assemblyFileText, assemblyLabel, type SetAssemblyView } from "./set-assemblies.ts";

export interface AssemblyPlacementView {
  readonly pending: string | null;
  readonly refused: { readonly item: string; readonly reason: string } | null;
}

export interface IAssemblyPlacer {
  view(): AssemblyPlacementView;
  subscribe(listener: () => void): () => void;
  place(assembly: SetAssemblyView): Promise<boolean>;
}

@injectable()
export class AssemblyPlacer implements IAssemblyPlacer {
  private readonly listeners = new Set<() => void>();
  private state: AssemblyPlacementView = { pending: null, refused: null };

  constructor(@inject(EDITOR) private readonly editor: Pick<IEditor, "pickLibraryModel">) {}

  view(): AssemblyPlacementView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async place(assembly: SetAssemblyView): Promise<boolean> {
    if (this.state.pending !== null) return false;
    this.set({ pending: assembly.item, refused: null });
    const { url, sha256, name } = assembly.file;
    const downloaded = await pinnedBytes({ url, sha256, file: name });
    if (typeof downloaded === "string") {
      this.set({ pending: null, refused: { item: assembly.item, reason: downloaded } });
      return false;
    }
    const text = assemblyFileText(new TextDecoder().decode(downloaded), assembly);
    const outcome = await this.editor.pickLibraryModel({
      name: `${assemblyLabel(assembly.title, assembly.setLabel)}.mpd`,
      bytes: new TextEncoder().encode(text),
    });
    this.set({
      pending: null,
      refused: outcome.kind === "refused" ? { item: assembly.item, reason: outcome.reason } : null,
    });
    return outcome.kind === "added";
  }

  private set(next: AssemblyPlacementView): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
