import { STUD_LDU } from "@brr/math";
import { INDEXED_DB, worldDatabaseName } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";
import { WORLD_SESSION } from "../tokens.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { trackToolId } from "./track-edit-session.ts";

const TIMEOUT_MS = 30_000;

async function damageArea(origin: IDBFactory, id: string, area: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const opening = origin.open(worldDatabaseName(id));
    opening.addEventListener("error", () => reject(opening.error));
    opening.addEventListener("success", () => {
      const db = opening.result;
      const writing = db.transaction("shards", "readwrite");
      writing.objectStore("shards").delete(area);
      writing.addEventListener("complete", () => {
        db.close();
        resolve();
      });
    });
  });
}

it(
  "opens the rest of a layout whose track runs out of an area this browser can't read any more, read-only",
  async () => {
    const origin = new IDBFactory();
    const before = await startAimedEditor((bound) => {
      bound.rebind(INDEXED_DB).toConstantValue(origin);
    });
    await chosen(before.editor, trackToolId("ldraw:74746"));
    before.editor.setTrackBuildPiers(false);
    before.backend.aim(-48 * STUD_LDU, 0);
    before.editor.pointerMove(0, 0);
    before.editor.dragStart(0, 0);
    before.backend.aim(48 * STUD_LDU, 0);
    before.editor.dragMove(0, 0);
    before.editor.dragEnd(0, 0, 0);
    before.editor.dropTrackEnd();
    await chosen(before.editor, null);
    expect(await before.container.get(WORLD_SESSION).saveWorld()).toBe(true);
    const saved = before.editor.snapshot().world;
    before.editor.dispose();
    await damageArea(origin, saved?.id ?? "", "0_0");

    const { editor } = await startAimedEditor((bound) => {
      bound.rebind(INDEXED_DB).toConstantValue(origin);
    });
    const opened = editor.snapshot();
    editor.dispose();

    expect({
      status: opened.status,
      sameWorld: opened.world?.id === saved?.id,
      readOnly: opened.readOnly,
      partUnread: opened.world?.partUnread,
      worlds: opened.worlds.length,
      someTrackMissing: (opened.world?.track ?? 0) < (saved?.track ?? 0),
      someTrackLeft: (opened.world?.track ?? 0) > 0,
    }).toEqual({
      status: "ready",
      sameWorld: true,
      readOnly: true,
      partUnread: true,
      worlds: 1,
      someTrackMissing: true,
      someTrackLeft: true,
    });
  },
  TIMEOUT_MS,
);
