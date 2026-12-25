import type { NoteEntry, NotePoint } from "@brr/domain";
import type { TextNoteV2 } from "@brr/schema/world";
import { DraggedNoteTool } from "./dragged-note-tool.ts";
import { textContains, textCorners } from "./text-frame.ts";

const NEW_LABEL_TEXT = "Label";

export class TextTool extends DraggedNoteTool<TextNoteV2> {
  protected override noteOf({ note }: NoteEntry): TextNoteV2 | null {
    return note.kind === "text" ? note : null;
  }

  protected override contains(note: TextNoteV2, x: number, z: number, reachLdu: number): boolean {
    return textContains(note, x, z, reachLdu);
  }

  protected override corners(note: TextNoteV2, dx: number, dz: number) {
    return textCorners({ ...note, x: note.x + dx, z: note.z + dz });
  }

  protected override place(at: NotePoint): void {
    if (this.host.selectedEntry()) {
      this.host.choose(null);
      return;
    }
    const layer = this.host.newLayer();
    if (layer === null) return;
    const style = this.host.newStyle();
    const id = this.host.add({
      kind: "text",
      layer,
      text: NEW_LABEL_TEXT,
      x: at.x,
      z: at.z,
      rot: 0,
      heightStuds: style.textHeightStuds,
      color: style.textColor,
    });
    if (id !== null) this.host.choose(id, true);
  }
}
