import {
  CLUB_LIBRARY,
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  SHOWCASE,
  STARTER_WORLDS,
  type EditorSnapshot,
} from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmationsContext, ConfirmHost } from "./confirm-dialog.tsx";
import { useFileCommands } from "./file-menu.tsx";
import { useModelFilePicker } from "./model-file-picker.tsx";
import { WorldTitle } from "./world-title.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TRACK_ONLY = { placements: 0, track: 20 } as const;

it("counts a track-only world's track in the Worlds list and the delete question, names each row's buttons after its world, and warns that the browser may clear it", () => {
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
  fireEvent.click(screen.getByRole("button", { name: "Delete Oval" }));

  expect({
    contents: screen
      .getByRole("button", { name: "Delete Oval" })
      .closest("li")
      ?.querySelector("[data-world-contents]")?.textContent,
    asked: [...screen.getByRole("alertdialog").querySelectorAll("h2, p")].map(
      (part) => part.textContent,
    ),
    opens: screen.queryByRole("button", { name: "Open Oval" }) !== null,
    warned: screen.queryByText("Browser may clear it") !== null,
  }).toEqual({
    contents: "0 placements · 20 track pieces",
    asked: ['Delete "Oval"?', "It has 0 placements · 20 track pieces. This can't be undone."],
    opens: true,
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
