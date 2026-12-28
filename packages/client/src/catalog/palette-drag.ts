import { inject, injectable } from "inversify";
import type { EditorMode, IEditor } from "../edit/editor.ts";
import { noteToolOf } from "../notes/note-tool.ts";
import { EDITOR } from "../tokens.ts";

export interface IPaletteDrag {
  start(item: string): void;
  startPick(pick: () => Promise<boolean>): void;
  drop(ndcX: number, ndcY: number, eventTimeMs: number): void;
  end(): void;
}

interface DragSession {
  item: string | null;
  readonly activeBefore: string | null;
  readonly modeBefore: EditorMode;
  readonly heldMark: number;
}

interface Drop {
  readonly ndcX: number;
  readonly ndcY: number;
  readonly eventTimeMs: number;
}

interface HeldDrop {
  readonly session: DragSession;
  readonly drop: Drop;
  readonly inDropView: (place: () => void) => void;
  readonly stop: () => void;
  ended: boolean;
}

@injectable()
export class PaletteDrag implements IPaletteDrag {
  private session: DragSession | null = null;
  private held: HeldDrop | null = null;
  private unpicked: DragSession | null = null;

  constructor(
    @inject(EDITOR)
    private readonly editor: Pick<
      IEditor,
      | "snapshot"
      | "subscribe"
      | "onWorldClosed"
      | "chooseItem"
      | "heldMark"
      | "pickFor"
      | "restoreHeld"
      | "setMeasuring"
      | "setTableTool"
      | "setNoteTool"
      | "pointerMove"
      | "click"
      | "savePointerView"
    >,
  ) {
    editor.onWorldClosed(() => this.abandon());
  }

  start(item: string): void {
    this.begin(item);
    this.editor.pickFor(() => this.editor.chooseItem(item));
  }

  startPick(pick: () => Promise<boolean>): void {
    const session = this.begin(null);
    void this.editor.pickFor(pick).then((picked) => this.picked(session, picked));
  }

  drop(ndcX: number, ndcY: number, eventTimeMs: number): void {
    const session = this.session;
    if (!session) return;
    const drop = { ndcX, ndcY, eventTimeMs };
    if (this.loaded(session)) {
      this.place(drop);
      return;
    }
    this.held?.stop();
    const stop = this.editor.subscribe(() => {
      if (this.held?.session === session && this.loaded(session)) {
        queueMicrotask(() => this.landHeld(session));
      }
    });
    this.held = { session, drop, inDropView: this.editor.savePointerView(), stop, ended: false };
  }

  end(): void {
    const finished = this.session;
    this.session = null;
    if (!finished) return;
    if (this.held?.session === finished) {
      this.held.ended = true;
      return;
    }
    if (finished.item === null) this.unpicked = finished;
    else this.restore(finished);
  }

  private begin(item: string | null): DragSession {
    const { activeItem, mode } = this.editor.snapshot();
    const session = {
      item,
      activeBefore: activeItem,
      modeBefore: mode,
      heldMark: this.editor.heldMark(),
    };
    this.session = session;
    this.unpicked = null;
    return session;
  }

  private loaded(session: DragSession): boolean {
    return session.item !== null && this.editor.snapshot().pendingItem !== session.item;
  }

  private picked(session: DragSession, picked: boolean): void {
    const ended = this.unpicked === session;
    if (ended) this.unpicked = null;
    if (!ended && this.session !== session && this.held?.session !== session) return;
    session.item = picked ? this.editor.snapshot().activeItem : null;
    if (session.item === null) {
      if (this.session === session) this.session = null;
      if (this.held?.session === session) this.landHeld(session);
      this.editor.restoreHeld(session.activeBefore, session.heldMark, session.activeBefore);
    } else if (ended) this.restore(session);
    else if (this.loaded(session)) this.landHeld(session);
  }

  private landHeld(session: DragSession): void {
    const held = this.held;
    if (held?.session !== session) return;
    held.stop();
    this.held = null;
    const { activeItem } = this.editor.snapshot();
    if (session.item === null) return;
    if (activeItem === session.item) held.inDropView(() => this.place(held.drop));
    if (held.ended && (activeItem === session.item || activeItem === null)) this.restore(session);
  }

  private place(drop: Drop): void {
    this.editor.pointerMove(drop.ndcX, drop.ndcY);
    this.editor.click(drop.ndcX, drop.ndcY, drop.eventTimeMs);
  }

  private abandon(): void {
    const dragged = this.session ?? this.held?.session ?? null;
    this.session = null;
    this.held?.stop();
    this.held = null;
    this.unpicked = null;
    if (dragged === null) return;
    const note = noteToolOf(dragged.modeBefore);
    if (note !== null) this.editor.setNoteTool(note);
    else if (dragged.modeBefore === "measure") this.editor.setMeasuring(true);
    else if (dragged.modeBefore === "table") this.editor.setTableTool(true);
    else this.restore(dragged);
  }

  private restore(finished: DragSession): void {
    this.editor.restoreHeld(finished.activeBefore, finished.heldMark, finished.item);
  }
}
