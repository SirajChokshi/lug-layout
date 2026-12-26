import { EDITOR, mainThreadModules, STARTER_WORLDS, type EditorSnapshot } from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFileCommands } from "./file-menu.tsx";
import type { ModelFilePicker } from "./model-file-picker.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openedWorldsDialog(namedVersions: number | null) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const editor = container.get(EDITOR);
  const starters = container.get(STARTER_WORLDS);
  const snapshot: EditorSnapshot = {
    ...editor.snapshot(),
    status: "ready",
    world: {
      id: "club",
      name: "Club loop",
      placements: 0,
      track: 0,
      shards: 0,
      save: "saved",
      pinnedBundleVersion: "test",
      openMs: 0,
      newerStations: false,
    },
    worlds: [{ id: "yard", name: "Yard", placements: 4, track: 0, shards: 1, savedAt: 0 }],
  };
  vi.spyOn(editor, "keepStoredWorld").mockResolvedValue(undefined);
  vi.spyOn(editor, "versionCount").mockResolvedValue(namedVersions);
  const deleteWorld = vi.spyOn(editor, "deleteWorld").mockResolvedValue(true);
  const picker: ModelFilePicker = {
    pickModels: vi.fn<ModelFilePicker["pickModels"]>(),
    pickLayout: vi.fn<ModelFilePicker["pickLayout"]>(),
    pickBlueBrick: vi.fn<ModelFilePicker["pickBlueBrick"]>(),
  };
  function FileMenu() {
    const files = useFileCommands(editor, snapshot, starters, picker);
    return createElement(
      Fragment,
      null,
      createElement("button", { onClick: () => files.run("open-world") }, "Worlds"),
      files.elements,
    );
  }
  render(createElement(FileMenu));
  await userEvent.click(screen.getByRole("button", { name: "Worlds" }));
  return { deleteWorld };
}

it.each([
  { versions: 0, prompt: 'Delete "Yard"?' },
  { versions: 1, prompt: 'Delete "Yard" and its named version?' },
  { versions: 3, prompt: 'Delete "Yard" and its 3 named versions?' },
  { versions: null, prompt: 'Delete "Yard" and any named versions it has?' },
])(
  "asks $prompt before it deletes a world whose named versions number $versions, and keeps the world when the builder says no",
  async ({ versions, prompt }) => {
    const { deleteWorld } = await openedWorldsDialog(versions);
    const confirm = vi.fn<(question?: string) => boolean>().mockReturnValue(false);
    vi.stubGlobal("confirm", confirm);

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    const deletedAfterNo = deleteWorld.mock.calls.length;
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(deleteWorld).toHaveBeenCalledOnce());

    expect({ asked: confirm.mock.calls, deletedAfterNo, deleted: deleteWorld.mock.calls }).toEqual({
      asked: [[prompt], [prompt]],
      deletedAfterNo: 0,
      deleted: [["yard"]],
    });
  },
);
