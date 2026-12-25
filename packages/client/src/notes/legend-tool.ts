import type { NoteEntry, NotePoint } from "@brr/domain";
import type { LegendNoteV2 } from "@brr/schema/world";
import { nearestStud } from "../edit/group-transform.ts";
import { LEGEND_TITLE, legendContains, legendCorners } from "./legend-frame.ts";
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

const NO_ZONES = "Draw a zone first: a legend lists the zones' colours";

interface LegendMove {
  readonly entry: NoteEntry;
  readonly legend: LegendNoteV2;
  readonly pressX: number;
  readonly pressZ: number;
  dx: number;
  dz: number;
}

export class LegendTool implements NoteTool {
  private moving: LegendMove | null = null;
  private placing: NotePoint | null = null;
  private cursor: NotePoint | null = null;

  constructor(private readonly host: NoteToolHost) {}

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
    const under = topmost(
      this.host,
      (entry) =>
        entry.note.kind === "legend" &&
        legendContains(entry.note, pointer.x, pointer.z, pointer.reachLdu),
    );
    const legend = under?.note.kind === "legend" ? under.note : null;
    this.moving =
      under && legend
        ? { entry: under, legend, pressX: pointer.x, pressZ: pointer.z, dx: 0, dz: 0 }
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
    const { entry, legend, dx, dz } = moving;
    const { index: _index, ...body } = legend;
    const moved = dx !== 0 || dz !== 0;
    if (!moved || this.host.update(entry.id, { ...body, x: legend.x + dx, z: legend.z + dz })) {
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
    const { legend, dx, dz } = moving;
    out.frame(legendCorners(legend, dx, dz), DRAFT_RGB);
  }

  private place(at: NotePoint): void {
    if (this.host.selectedEntry()) {
      this.host.choose(null);
      return;
    }
    const entries = this.host.legendEntries();
    if (entries.length === 0) {
      this.host.refuse(NO_ZONES);
      return;
    }
    const layer = this.host.newLayer();
    if (layer === null) return;
    const id = this.host.add({
      kind: "legend",
      layer,
      x: at.x,
      z: at.z,
      title: LEGEND_TITLE,
      entries: [...entries],
    });
    if (id !== null) this.host.choose(id, true);
  }
}
