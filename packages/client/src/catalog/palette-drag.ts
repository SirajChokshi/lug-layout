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
  readonly inDropView: (place: () => void) => void;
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
  private latest: DragSession | null = null;
  private readonly loading = new Set<DragSession>();

  constructor(
    @inject(EDITOR)
    private readonly editor: Pick<
      IEditor,
      | "snapshot"
      | "onWorldClosed"
      | "chooseItem"
      | "heldMark"
      | "pickFor"
      | "whileHeld"
      | "restoreHeld"
      | "releaseHeld"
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
    const session = this.begin(item);
    this.editor.pickFor(session.heldBefore, () => this.editor.chooseItem(item));
  }

  startPick(pick: () => Promise<string | null>): void {
    const session = this.begin(null);
    this.loading.add(session);
    void this.editor
      .pickFor(session.heldBefore, pick)
      .then((item) => this.picked(session, item))
      .finally(() => this.loading.delete(session));
  }

  drop(ndcX: number, ndcY: number, eventTimeMs: number): void {
    const session = this.session;
    if (!session) return;
    const drop = { ndcX, ndcY, eventTimeMs, inDropView: this.editor.savePointerView() };
    if (session.item === null) session.drop = drop;
    else this.place(session, session.item, drop);
  }

  end(): void {
    const session = this.session;
    this.session = null;
    if (!session) return;
    session.ended = true;
    if (session.item !== null) this.editor.restoreHeld(session.heldBefore, session.item);
  }

  private begin(item: string | null): DragSession {
    const before = this.latest;
    const loading = before !== null && this.loads(before.heldBefore);
    const heldBefore = this.editor.heldMark(loading ? before.heldBefore : undefined);
    const earlier = before?.heldBefore === heldBefore ? before : null;
    const session = {
      item,
      drop: null,
      ended: false,
      heldBefore,
      modeBefore: earlier?.modeBefore ?? this.editor.snapshot().mode,
    };
    this.session = session;
    this.latest = session;
    return session;
  }

  private loads(mark: HeldMark): boolean {
    for (const { heldBefore } of this.loading) if (heldBefore === mark) return true;
    return false;
  }

  private picked(session: DragSession, item: string | null): void {
    if (!this.loading.delete(session)) return;
    if (item === null) {
      if (this.session === session) this.session = null;
      session.ended = true;
      const { heldBefore } = session;
      const owner = this.latest?.heldBefore === heldBefore ? this.latest : session;
      if (owner.ended && !this.loads(heldBefore)) this.editor.releaseHeld(heldBefore);
      return;
    }
    session.item = item;
    if (session.drop !== null) this.place(session, item, session.drop);
    const { heldBefore } = session;
    const owner = this.latest?.heldBefore === heldBefore ? this.latest : session;
    if (owner.ended) {
      this.editor.whileHeld(heldBefore, item, () => this.editor.restoreHeld(heldBefore, item));
    } else if (owner !== session) {
      this.editor.whileHeld(heldBefore, item, () =>
        this.editor.pickFor(heldBefore, () => this.editor.chooseItem(owner.item)),
      );
    }
  }

  private place(session: DragSession, item: string, drop: Drop): void {
    drop.inDropView(() => {
      this.editor.pointerMove(drop.ndcX, drop.ndcY);
      this.editor.whileHeld(session.heldBefore, item, () =>
        this.editor.click(drop.ndcX, drop.ndcY, drop.eventTimeMs),
      );
    });
  }

  private abandon(): void {
    const [dragged = this.session] = this.loading;
    this.session = null;
    this.latest = null;
    this.loading.clear();
    if (dragged === null) return;
    const note = noteToolOf(dragged.modeBefore);
    if (note !== null) this.editor.setNoteTool(note);
    else if (dragged.modeBefore === "measure") this.editor.setMeasuring(true);
    else if (dragged.modeBefore === "table") this.editor.setTableTool(true);
    else this.editor.restoreHeld(dragged.heldBefore, dragged.item);
  }
}
