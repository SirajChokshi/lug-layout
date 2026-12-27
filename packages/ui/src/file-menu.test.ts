import {
  CLUB_LIBRARY,
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  SHOWCASE,
  STARTER_WORLDS,
  type EditorSnapshot,
  type IEditor,
} from "@brr/client";
import type { WorldVersionEntry } from "@brr/schema/world";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmationsContext, ConfirmHost } from "./confirm-dialog.tsx";
import { useFileCommands } from "./file-menu.tsx";
import { useModelFilePicker, type ModelFilePicker } from "./model-file-picker.tsx";
import { WorldTitle } from "./world-title.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const TRACK_ONLY = { placements: 0, track: 20 } as const;

it("counts a track-only world's track in the Worlds list and the delete question, names each row's buttons after its world, and warns that the browser may clear it", async () => {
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
  const showcase = container.get(SHOWCASE);
  const base = editor.snapshot();
  const snapshot: EditorSnapshot = {
    ...base,
    status: "ready",
    storageError: null,
    storageKept: "best-effort",
    placements: 0,
    world: {
      id: "open",
      name: "Yard",
      ...TRACK_ONLY,
      shards: 1,
      save: "saved",
      pinnedBundleVersion: "",
      openMs: 0,
      newerStations: false,
    },
    worlds: [
      { id: "open", name: "Yard", ...TRACK_ONLY, shards: 1, savedAt: 0 },
      { id: "oval", name: "Oval", ...TRACK_ONLY, shards: 1, savedAt: 0 },
    ],
  };
  function Shell() {
    const { picker } = useModelFilePicker(editor, container.get(CLUB_LIBRARY));
    const { run, elements } = useFileCommands(editor, snapshot, starters, picker);
    return createElement(
      "div",
      null,
      createElement(WorldTitle, { editor, snapshot, showcase, narrow: false }),
      createElement("button", { type: "button", onClick: () => run("open-world") }, "Worlds"),
      elements,
    );
  }
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(Shell),
      createElement(ConfirmHost),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Worlds" }));
  vi.spyOn(editor, "versionCount").mockResolvedValue(0);
  fireEvent.click(screen.getByRole("button", { name: "Delete Oval" }));
  await screen.findByRole("alertdialog");

  expect({
    contents: screen
      .getByRole("button", { name: "Delete Oval" })
      .closest("li")
      ?.querySelector("[data-world-contents]")?.textContent,
    asked: [...screen.getByRole("alertdialog").querySelectorAll("h2, p")].map(
      (part) => part.textContent,
    ),
    opens: screen.queryByRole("button", { name: "Open Oval" }) !== null,
    renames: screen.queryByRole("button", { name: "Rename Oval" }) !== null,
    warned: screen.queryByText("Browser may clear it") !== null,
  }).toEqual({
    contents: "0 pieces · 20 track pieces",
    asked: ['Delete "Oval"?', "It has 0 pieces · 20 track pieces. This can't be undone."],
    opens: true,
    renames: true,
    warned: true,
  });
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
    pickClubFolder: () => undefined,
  };
  const Menu = () => useFileCommands(editor, snapshot, starters, picker).elements;
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(Fragment, null, createElement(Menu), createElement(ConfirmHost)),
    ),
  );
  const file = new File(["world"], "yard.brr.zip");
  fireEvent.change(screen.getByLabelText("Import a .brr.zip world"), {
    target: { files: [file] },
  });
  return importWorld;
}

it("asks before an import replaces a world this browser can't store that holds laid track but no placement", async () => {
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

  expect(screen.getByRole("alertdialog", { name: 'Replace unsaved "World 1"?' })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(importWorld).not.toHaveBeenCalled();
});

it("imports over an empty world this browser can't store without asking", async () => {
  const importWorld = importing({
    storageError: "storage is off",
    unsavedEdits: false,
    placements: 0,
  });

  await vi.waitFor(() => expect(importWorld).toHaveBeenCalledOnce());
  expect(screen.queryByRole("alertdialog")).toBeNull();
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
    pickClubFolder: vi.fn<ModelFilePicker["pickClubFolder"]>(),
  };
  function FileMenu() {
    const files = useFileCommands(editor, snapshot, starters, picker);
    return createElement(
      "div",
      null,
      createElement("button", { onClick: () => files.run("open-world") }, "Worlds"),
      files.elements,
    );
  }
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(FileMenu),
      createElement(ConfirmHost),
    ),
  );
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
    const remove = screen.getByRole("button", { name: "Delete Yard" });

    await userEvent.click(remove);
    const first = await screen.findByRole("alertdialog");
    const askedFirst = within(first).getByRole("heading").textContent;
    fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const deletedAfterNo = deleteWorld.mock.calls.length;

    await userEvent.click(remove);
    const second = await screen.findByRole("alertdialog");
    const askedSecond = within(second).getByRole("heading").textContent;
    fireEvent.click(within(second).getByRole("button", { name: "Delete" }));
    await vi.waitFor(() => expect(deleteWorld).toHaveBeenCalledOnce());

    expect({
      asked: [askedFirst, askedSecond],
      deletedAfterNo,
      deleted: deleteWorld.mock.calls,
    }).toEqual({
      asked: [prompt, prompt],
      deletedAfterNo: 0,
      deleted: [["yard"]],
    });
  },
);

function openVersionsDialog(
  versions: ReadonlyArray<WorldVersionEntry>,
  comparison: IEditor["comparison"] = null,
): void {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor: IEditor = Object.create(container.get(EDITOR), {
    versions: { value: versions },
    comparison: { value: comparison },
  });
  const starters = container.get(STARTER_WORLDS);
  const picker: ModelFilePicker = {
    pickModels() {},
    pickLayout() {},
    pickBlueBrick() {},
    pickClubFolder() {},
  };
  function Menu() {
    const { run, elements } = useFileCommands(editor, editor.snapshot(), starters, picker);
    return createElement(
      Fragment,
      null,
      createElement("button", { onClick: () => run("world-versions") }, "Open versions"),
      elements,
    );
  }

  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(Menu),
      createElement(ConfirmHost),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open versions" }));
}

function savedVersion(version: number, name: string): WorldVersionEntry {
  return { version, name, savedAt: 0 };
}

it("names each version's buttons after it, so two Compare buttons don't read the same", () => {
  openVersionsDialog([savedVersion(1, "Friday"), savedVersion(2, "Saturday")], {
    version: 1,
    name: "Friday",
    added: 0,
    removed: 0,
    moved: 0,
  });

  const rows = within(screen.getByRole("list", { name: "Saved versions" }));
  expect(
    ["Compare with Saturday", "Stop comparing with Friday"].map(
      (name) => rows.getByRole("button", { name }).textContent,
    ),
  ).toEqual(["Compare", "Stop comparing"]);
});

it("shows an unnamed version under the name it will be saved with once an older version is deleted", () => {
  openVersionsDialog([savedVersion(2, "Version 2"), savedVersion(3, "Version 3")]);

  expect(screen.getByLabelText("Save this layout as").getAttribute("placeholder")).toBe(
    "Version 4",
  );
});
