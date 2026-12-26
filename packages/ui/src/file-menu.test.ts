import { EDITOR, mainThreadModules, STARTER_WORLDS, type EditorSnapshot } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFileCommands } from "./file-menu.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function importing(shown: Partial<EditorSnapshot>) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const starters = container.get(STARTER_WORLDS);
  const snapshot = { ...editor.snapshot(), ...shown };
  vi.spyOn(editor, "snapshot").mockReturnValue(snapshot);
  const importWorld = vi.spyOn(editor, "importWorld").mockResolvedValue(true);
  const picker = {
    pickModels: () => undefined,
    pickLayout: () => undefined,
    pickBlueBrick: () => undefined,
  };
  const Menu = () => useFileCommands(editor, snapshot, starters, picker).elements;
  render(createElement(Menu));
  const file = new File(["world"], "yard.brr.zip");
  fireEvent.change(screen.getByLabelText("Import a .brr.zip world"), {
    target: { files: [file] },
  });
  return importWorld;
}

it("asks before an import replaces a world this browser can't store that holds laid track but no placement", () => {
  const confirm = vi.fn<typeof window.confirm>(() => false);
  vi.stubGlobal("confirm", confirm);

  const importWorld = importing({
    storageError: "storage is off",
    unsavedEdits: true,
    placements: 0,
    world: {
      id: null,
      name: "World 1",
      placements: 0,
      track: 4,
      shards: 1,
      save: "saved",
      pinnedBundleVersion: "1",
      openMs: 0,
      newerStations: false,
    },
  });

  expect(confirm.mock.calls).toEqual([['Replace unsaved "World 1"?']]);
  expect(importWorld).not.toHaveBeenCalled();
});

it("imports over an empty world this browser can't store without asking", async () => {
  const confirm = vi.fn<typeof window.confirm>(() => false);
  vi.stubGlobal("confirm", confirm);

  const importWorld = importing({
    storageError: "storage is off",
    unsavedEdits: false,
    placements: 0,
  });

  await vi.waitFor(() => expect(importWorld).toHaveBeenCalledOnce());
  expect(confirm).not.toHaveBeenCalled();
});
