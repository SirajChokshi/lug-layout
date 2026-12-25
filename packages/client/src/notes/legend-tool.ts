import type { NoteEntry, NotePoint } from "@brr/domain";
import type { LegendNoteV2 } from "@brr/schema/world";
import { DraggedNoteTool } from "./dragged-note-tool.ts";
import { LEGEND_TITLE, legendContains, legendCorners } from "./legend-frame.ts";

const NO_ZONES = "Draw a zone first: a legend lists the zones' colours";

export class LegendTool extends DraggedNoteTool<LegendNoteV2> {
  protected override noteOf({ note }: NoteEntry): LegendNoteV2 | null {
    return note.kind === "legend" ? note : null;
  }

  protected override contains(note: LegendNoteV2, x: number, z: number, reachLdu: number): boolean {
    return legendContains(note, x, z, reachLdu);
  }

  protected override corners(note: LegendNoteV2, dx: number, dz: number) {
    return legendCorners(note, dx, dz);
  }

  protected override place(at: NotePoint): void {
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
