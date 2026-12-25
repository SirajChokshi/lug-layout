import type { NoteEntry, NotePoint } from "@brr/domain";
import type { LegendNoteV2, TextNoteV2 } from "@brr/schema/world";
import { nearestStud } from "../edit/group-transform.ts";
import { DRAFT_RGB, type NoteSketch } from "./note-sketch.ts";
import {
  studAt,
  studsAt,
  topmost,
  type NoteDraftKind,
  type NotePointer,
  type NoteTool,
  type NoteToolHost,
} from "./note-tool.ts";

type DraggableNote = TextNoteV2 | LegendNoteV2;

interface NoteMove<Note extends DraggableNote> {
  readonly entry: NoteEntry;
  readonly note: Note;
  readonly pressX: number;
  readonly pressZ: number;
  dx: number;
  dz: number;
}

export abstract class DraggedNoteTool<Note extends DraggableNote> implements NoteTool {
  private moving: NoteMove<Note> | null = null;
  private placing: NotePoint | null = null;
  private cursor: NotePoint | null = null;

  constructor(protected readonly host: NoteToolHost) {}

  protected abstract noteOf(entry: NoteEntry): Note | null;
  protected abstract contains(note: Note, x: number, z: number, reachLdu: number): boolean;
  protected abstract corners(note: Note, dx: number, dz: number): Float64Array;
  protected abstract place(at: NotePoint): void;

  get draggedId(): string | null {
    return this.moving?.entry.id ?? null;
  }

  get draggedDx(): number {
    return this.moving?.dx ?? 0;
  }

  get draggedDz(): number {
    return this.moving?.dz ?? 0;
  }

  hover(pointer: NotePointer | null): void {
    this.cursor = pointer ? studAt(pointer) : null;
  }

  press(pointer: NotePointer): void {
    this.hover(pointer);
    const under = topmost(this.host, (entry) => {
      const note = this.noteOf(entry);
      return note !== null && this.contains(note, pointer.x, pointer.z, pointer.reachLdu);
    });
    const note = under ? this.noteOf(under) : null;
    this.moving =
      under && note
        ? { entry: under, note, pressX: pointer.x, pressZ: pointer.z, dx: 0, dz: 0 }
        : null;
    this.placing = this.moving ? null : studAt(pointer);
  }

  drag(pointer: NotePointer): void {
    this.hover(pointer);
    const moving = this.moving;
    if (!moving) return;
    moving.dx = nearestStud(pointer.x - moving.pressX);
    moving.dz = nearestStud(pointer.z - moving.pressZ);
  }

  release(pointer: NotePointer | null): void {
    if (pointer) this.drag(pointer);
    const { moving, placing } = this;
    this.dropPress();
    if (placing) this.place(placing);
    if (!moving) return;
    const { entry, note, dx, dz } = moving;
    const moved: DraggableNote = { ...note, x: note.x + dx, z: note.z + dz };
    const { index: _index, ...body } = moved;
    if ((dx === 0 && dz === 0) || this.host.update(entry.id, body)) {
      this.host.choose(entry.id);
    }
  }

  dropPress(): void {
    this.moving = null;
    this.placing = null;
  }

  cancel(): boolean {
    const moving = this.moving !== null;
    this.dropPress();
    return moving;
  }

  finish(): void {}

  takeBack(): boolean {
    return false;
  }

  draft(): NoteDraftKind | null {
    return this.moving ? "shape" : null;
  }

  detail(): string | null {
    if (this.moving) return `by ${studsAt({ x: this.moving.dx, z: this.moving.dz })}`;
    return this.cursor ? `at ${studsAt(this.cursor)}` : null;
  }

  replacing(): string | null {
    return null;
  }

  sketch(out: NoteSketch): void {
    const moving = this.moving;
    if (!moving) return;
    out.frame(this.corners(moving.note, moving.dx, moving.dz), DRAFT_RGB);
  }
}
