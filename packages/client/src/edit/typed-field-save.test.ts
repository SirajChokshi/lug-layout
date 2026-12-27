import { STUD_LDU } from "@brr/math";
import { INDEXED_DB, WORLD_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { INPUT_CONTROLLER, SIM_WORKER_FACTORY, WORLD_SESSION } from "../tokens.ts";
import { startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";

const TIMEOUT_MS = 30_000;

const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
});

async function editorWithSavedTrack() {
  const { container, editor, backend } = await startAimedEditor((bound) => {
    bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
    bound.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1);
  });
  if (!(editor instanceof Editor)) throw new Error("the editor is bound to another class");
  disposals.push(() => editor.dispose());
  await chosen(editor, trackToolId("ldraw:74746"));
  editor.setTrackBuildPiers(false);
  backend.aim(-48 * STUD_LDU, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  backend.aim(48 * STUD_LDU, 0);
  editor.dragMove(0, 0);
  editor.dragEnd(0, 0, 0);
  editor.dropTrackEnd();
  await chosen(editor, null);
  const session = container.get(WORLD_SESSION);
  const storedTrack = async (): Promise<number> => {
    await session.saveWorld();
    const stored = await container.get(WORLD_REPOSITORY).read(editor.snapshot().world?.id ?? "");
    if (!stored.ok) throw new Error("the world couldn't be read");
    return stored.value.manifest.track;
  };
  return { container, editor, storedTrack };
}

it(
  "saves an edit typed in a panel field, committed by the save shortcut while the layout engine still owes an answer",
  async () => {
    const { container, editor, storedTrack } = await editorWithSavedTrack();
    expect(await storedTrack()).toBeGreaterThan(0);
    let engineAnswers = false;
    const replay = editor["replay"].bind(editor);
    vi.spyOn(editor as unknown as { replay: typeof replay }, "replay").mockImplementation(
      (...args) => {
        if (!engineAnswers) throw LAYOUT_PENDING;
        replay(...args);
      },
    );
    const thrownFromBlur: unknown[] = [];
    const input = container.get(INPUT_CONTROLLER);
    input.setShell({
      runShellCommand: () => {},
      savePicture: () => {},
      overlayOpen: () => false,
      devCommands: () => false,
      closeOverlay: () => {},
      focusLayout: () => {},
      commitFocusedField: () => {
        try {
          editor.undo(0);
        } catch (error) {
          thrownFromBlur.push(error);
        }
      },
    });

    input.run("save", 0);
    engineAnswers = true;
    editor["layoutAnswered"]();

    expect({ thrownFromBlur, track: await storedTrack() }).toEqual({
      thrownFromBlur: [],
      track: 0,
    });
  },
  TIMEOUT_MS,
);
