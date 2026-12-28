import { inject, injectable } from "inversify";
import type { IEditor } from "../edit/editor.ts";
import { errorText } from "../edit/error-text.ts";
import type { ModelFileOutcome } from "../edit/world-session.ts";
import { EDITOR } from "../tokens.ts";
import type { SetAssemblyView } from "./set-assemblies.ts";

export interface AssemblyPlacementView {
  readonly pending: string | null;
  readonly refused: {
    readonly item: string;
    readonly reason: string;
    readonly transient: boolean;
  } | null;
}

export interface IAssemblyPlacer {
  view(): AssemblyPlacementView;
  subscribe(listener: () => void): () => void;
  place(assembly: SetAssemblyView): Promise<string | null>;
}

@injectable()
export class AssemblyPlacer implements IAssemblyPlacer {
  private readonly listeners = new Set<() => void>();
  private state: AssemblyPlacementView = { pending: null, refused: null };

  constructor(@inject(EDITOR) private readonly editor: Pick<IEditor, "pickSetPiece">) {}

  view(): AssemblyPlacementView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async place(assembly: SetAssemblyView): Promise<string | null> {
    if (this.state.pending !== null) return null;
    this.set({ pending: assembly.item, refused: null });
    const outcome = await this.editor
      .pickSetPiece(assembly.set, assembly.name)
      .catch((error: unknown): ModelFileOutcome => ({ kind: "refused", reason: errorText(error) }));
    this.set({
      pending: null,
      refused:
        outcome.kind === "refused"
          ? {
              item: assembly.item,
              reason: outcome.reason,
              transient: outcome.retry !== undefined,
            }
          : null,
    });
    return outcome.kind === "added" ? outcome.item : null;
  }

  private set(next: AssemblyPlacementView): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
