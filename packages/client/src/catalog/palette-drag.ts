import { inject, injectable } from "inversify";
import type { EditorMode, HeldMark, IEditor } from "../edit/editor.ts";
import { noteToolOf } from "../notes/note-tool.ts";
import { EDITOR } from "../tokens.ts";

export interface IPaletteDrag {
  start(item: string): void;
  startPick(pick: () => Promise<string | null>): void;
  drop(ndcX: number, ndcY: number, eventTimeMs: number): void;
  end(): void;
}

interface Drop {
  readonly ndcX: number;
  readonly ndcY: number;
  readonly eventTimeMs: number;
}

interface DragSession {
  item: string | null;
  drop: Drop | null;
  ended: boolean;
  readonly heldBefore: HeldMark;
  readonly modeBefore: EditorMode;
}

@injectable()
export class PaletteDrag implements IPaletteDrag {
  private session: DragSession | null = null;
  private readonly loading = new Set<DragSession>();

  constructor(
    @inject(EDITOR)
    private readonly editor: Pick<
      IEditor,
      | "snapshot"
      | "onWorldClosed"
      | "chooseItem"
      | "heldMark"
      | "whileHeld"
      | "restoreHeld"
      | "setMeasuring"
      | "setTableTool"
      | "setNoteTool"
      | "pointerMove"
      | "click"
    >,
  ) {
    editor.onWorldClosed(() => this.abandon());
  }

  start(item: string): void {
    this.begin(item);
    this.editor.chooseItem(item);
  }

  startPick(pick: () => Promise<string | null>): void {
    const session = this.begin(null);
    this.loading.add(session);
    void pick()
      .then((item) => this.picked(session, item))
      .finally(() => this.loading.delete(session));
  }

  drop(ndcX: number, ndcY: number, eventTimeMs: number): void {
    const session = this.session;
    if (!session) return;
    const drop = { ndcX, ndcY, eventTimeMs };
    if (session.item === null) session.drop = drop;
    else this.place(session.item, drop);
  }

  end(): void {
    const session = this.session;
    this.session = null;
    if (!session) return;
    session.ended = true;
    if (session.item !== null) this.editor.restoreHeld(session.heldBefore, session.item);
  }

  private begin(item: string | null): DragSession {
    const session = {
      item,
      drop: null,
      ended: false,
      heldBefore: this.editor.heldMark(),
      modeBefore: this.editor.snapshot().mode,
    };
    this.session = session;
    return session;
  }

  private picked(session: DragSession, item: string | null): void {
    if (!this.loading.delete(session)) return;
    if (item === null) {
      if (this.session === session) this.session = null;
      return;
    }
    session.item = item;
    if (session.drop !== null) this.place(item, session.drop);
    if (session.ended)
      this.editor.whileHeld(item, () => this.editor.restoreHeld(session.heldBefore, item));
  }

  private place(item: string, drop: Drop): void {
    this.editor.pointerMove(drop.ndcX, drop.ndcY);
    this.editor.whileHeld(item, () => this.editor.click(drop.ndcX, drop.ndcY, drop.eventTimeMs));
  }

  private abandon(): void {
    const [dragged = this.session] = this.loading;
    this.session = null;
    this.loading.clear();
    if (dragged === null) return;
    const note = noteToolOf(dragged.modeBefore);
    if (note !== null) this.editor.setNoteTool(note);
    else if (dragged.modeBefore === "measure") this.editor.setMeasuring(true);
    else if (dragged.modeBefore === "table") this.editor.setTableTool(true);
    else this.editor.restoreHeld(dragged.heldBefore, dragged.item);
  }
}
