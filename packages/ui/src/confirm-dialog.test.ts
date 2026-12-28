import {
  CLUB_LIBRARY,
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  OUTCOMES,
  STARTER_WORLDS,
  type EditorSnapshot,
  type IConfirmations,
  type IEditor,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmationsContext, ConfirmHost } from "./confirm-dialog.tsx";
import { useFileCommands } from "./file-menu.tsx";
import { KitLibrary } from "./kit-library.tsx";
import { useModelFilePicker } from "./model-file-picker.tsx";
import { WorldMenu } from "./world-menu.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function releaseOn(target: HTMLElement, at: { clientX?: number; clientY?: number } = {}): void {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  fireEvent.pointerUp(target, at);
}

const REQUEST = { title: 'Delete "World 1"?', detail: "This can't be undone.", action: "Delete" };

function services() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return {
    editor: container.get(EDITOR),
    outcomes: container.get(OUTCOMES),
    starters: container.get(STARTER_WORLDS),
    confirmations: container.get(CONFIRMATIONS),
    club: container.get(CLUB_LIBRARY),
  };
}

function mount(confirmations: IConfirmations, children: ReactNode) {
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: confirmations },
      children,
      createElement(ConfirmHost),
    ),
  );
}

function mountOverWorlds() {
  const { confirmations } = services();
  mount(
    confirmations,
    createElement(
      "section",
      { role: "dialog", "aria-modal": "true", "aria-label": "Worlds", tabIndex: -1 },
      createElement("button", { type: "button" }, "Delete world"),
    ),
  );
  return { confirmations, worlds: screen.getByRole("dialog", { name: "Worlds" }) };
}

function ask(confirmations: IConfirmations): Promise<boolean> {
  let answer: Promise<boolean> = Promise.resolve(false);
  act(() => {
    answer = confirmations.ask(REQUEST);
  });
  return answer;
}

describe("confirmation dialog", () => {
  it("keeps keys and dropped files from reaching the editor while it asks, and cancels on Escape wherever focus is", async () => {
    const { confirmations } = mountOverWorlds();
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent): void => {
      reached.push(event.key);
    };
    const onDrop = (): void => {
      reached.push("drop");
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("drop", onDrop);
    const answered = ask(confirmations);
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "o", ctrlKey: true });
    fireEvent(window, new Event("drop", { bubbles: true, cancelable: true }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyUp(document.body, { key: "Escape" });
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("drop", onDrop);

    expect({ answer: await answered, reached, open: screen.queryByRole("alertdialog") }).toEqual({
      answer: false,
      reached: [],
      open: null,
    });
  });

  it("swallows the repeats of a held Escape after it cancels, and gives focus back to the dialog underneath", async () => {
    const { confirmations, worlds } = mountOverWorlds();
    const opener = screen.getByRole("button", { name: "Delete world" });
    opener.focus();
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent): void => {
      reached.push(event.key);
    };
    window.addEventListener("keydown", onKey);
    ask(confirmations);
    opener.remove();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape", repeat: true });
    fireEvent.keyUp(document.activeElement ?? document.body, { key: "Escape" });
    const focused = document.activeElement;
    fireEvent.keyDown(focused ?? document.body, { key: "Escape" });
    window.removeEventListener("keydown", onKey);

    expect({ reached, focusInWorlds: worlds.contains(focused) }).toEqual({
      reached: ["Escape"],
      focusInWorlds: true,
    });
  });

  it("cancels from the backdrop only once the click ends, and keeps the key that opened it from repeating underneath", async () => {
    const { confirmations } = mountOverWorlds();
    const opener = screen.getByRole("button", { name: "Delete world" });
    opener.focus();
    fireEvent.keyDown(opener, { key: "Enter", code: "Enter" });
    const answered = ask(confirmations);
    const backdrop = screen.getByRole("alertdialog").parentElement;
    if (!backdrop) throw new Error("the confirmation has no backdrop");
    fireEvent.pointerDown(backdrop);
    const openAfterPress = screen.queryByRole("alertdialog") !== null;
    releaseOn(backdrop);
    fireEvent.click(backdrop);
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent): void => {
      reached.push(event.key);
    };
    window.addEventListener("keydown", onKey);
    fireEvent.keyDown(opener, { key: "Enter", code: "Enter", repeat: true });
    fireEvent.keyUp(opener, { key: "Enter", code: "Enter" });
    window.removeEventListener("keydown", onKey);

    expect({ openAfterPress, answer: await answered, reached }).toEqual({
      openAfterPress: true,
      answer: false,
      reached: [],
    });
  });

  it("ignores the second click of a double-click on its action", async () => {
    const { confirmations } = mountOverWorlds();
    const answered = ask(confirmations);
    const action = screen.getByRole("button", { name: "Delete" });
    fireEvent.click(action, { detail: 2 });
    const stillOpen = screen.queryByRole("alertdialog") !== null;
    fireEvent.click(action, { detail: 1 });

    expect({ stillOpen, answer: await answered }).toEqual({ stillOpen: true, answer: true });
  });
});

function worldOf(editor: IEditor, save: "saved" | "failed") {
  return {
    id: "world-1",
    name: "Harbor",
    placements: 2,
    track: 0,
    shards: 1,
    save,
    pinnedBundleVersion: editor.snapshot().world?.pinnedBundleVersion ?? "",
    newerStations: false,
    openMs: 0,
  };
}

async function cancelThenConfirm(
  open: () => void,
  action: string,
  acted: () => number,
): Promise<{ readonly afterCancel: number; readonly afterConfirm: number }> {
  open();
  const first = screen.getByRole("alertdialog");
  fireEvent.click(within(first, "Cancel"));
  await act(async () => {});
  const afterCancel = acted();
  open();
  const second = screen.getByRole("alertdialog");
  fireEvent.click(within(second, action));
  await act(async () => {});
  return { afterCancel, afterConfirm: acted() };
}

function within(dialog: HTMLElement, name: string): HTMLElement {
  const button = [...dialog.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!button) throw new Error(`the confirmation has no ${name} button`);
  return button;
}

function openDiscard(): void {
  fireEvent.click(screen.getByRole("button", { name: "Discard unsaved edits", hidden: true }));
}

function openUnloadedDelete(): void {
  const row = document.querySelector('[data-unloaded="placement 0"] button');
  if (!row) throw new Error("the unloaded placement has no Delete");
  fireEvent.click(row);
}

function openKitRemove(): void {
  fireEvent.click(screen.getByRole("button", { name: "Remove Depot", hidden: true }));
}

describe("pointer gestures around the confirmation", () => {
  it("keeps the rest of the double-click that closed it from reaching the control underneath", async () => {
    const { confirmations } = mountOverWorlds();
    const underneath = screen.getByRole("button", { name: "Delete world" });
    const reached: string[] = [];
    underneath.addEventListener("click", () => reached.push("click"));
    underneath.addEventListener("pointerdown", () => reached.push("pointerdown"));
    const answered = ask(confirmations);
    const at = { clientX: 40, clientY: 40 };
    fireEvent.pointerDown(screen.getByRole("button", { name: "Delete" }), at);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }), { ...at, detail: 1 });
    await act(async () => {});
    fireEvent.pointerDown(underneath, at);
    fireEvent.pointerUp(underneath, at);
    fireEvent.click(underneath, { ...at, detail: 2 });

    expect({ answer: await answered, reached }).toEqual({ answer: true, reached: [] });
  });

  it("swallows the double-click event and a second tap that lands a little away", async () => {
    const { confirmations } = mountOverWorlds();
    const underneath = screen.getByRole("button", { name: "Delete world" });
    const reached: string[] = [];
    for (const type of ["pointerdown", "click", "dblclick"]) {
      underneath.addEventListener(type, () => reached.push(type));
    }
    const answered = ask(confirmations);
    const action = screen.getByRole("button", { name: "Delete" });
    fireEvent.pointerDown(action, { clientX: 40, clientY: 40, pointerType: "touch" });
    fireEvent.click(action, { clientX: 40, clientY: 40, detail: 1 });
    await act(async () => {});
    const tap = { clientX: 64, clientY: 52, pointerType: "touch" };
    fireEvent.pointerDown(underneath, tap);
    fireEvent.pointerUp(underneath, tap);
    fireEvent.click(underneath, { ...tap, detail: 2 });
    fireEvent.dblClick(underneath, { ...tap, detail: 2 });

    expect({ answer: await answered, reached }).toEqual({ answer: true, reached: [] });
  });

  it("stays open when the second click of the double-click that opened it lands on Cancel or the backdrop", async () => {
    const { confirmations } = mountOverWorlds();
    const answered = ask(confirmations);
    const dialog = screen.getByRole("alertdialog");
    const backdrop = dialog.parentElement;
    if (!backdrop) throw new Error("the confirmation has no backdrop");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }), { detail: 2 });
    fireEvent.pointerDown(backdrop);
    releaseOn(backdrop);
    fireEvent.click(backdrop, { detail: 2 });
    const stillOpen = screen.queryByRole("alertdialog") !== null;
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }), { detail: 1 });

    expect({ stillOpen, answer: await answered }).toEqual({ stillOpen: true, answer: false });
  });

  it("ignores a second tap of the touch double-tap that opened it", async () => {
    const { confirmations } = mountOverWorlds();
    const opener = screen.getByRole("button", { name: "Delete world" });
    fireEvent.pointerDown(opener, { clientX: 40, clientY: 40, pointerType: "touch" });
    fireEvent.click(opener, { clientX: 40, clientY: 40, detail: 1 });
    const answered = ask(confirmations);
    const action = screen.getByRole("button", { name: "Delete" });
    const tap = { clientX: 52, clientY: 48, pointerType: "touch" };
    fireEvent.pointerDown(action, tap);
    fireEvent.pointerUp(action, tap);
    fireEvent.click(action, { ...tap, detail: 1 });
    const stillOpen = screen.queryByRole("alertdialog") !== null;
    fireEvent.pointerDown(action, { clientX: 200, clientY: 200, pointerType: "touch" });
    fireEvent.click(action, { clientX: 200, clientY: 200, detail: 1 });

    expect({ stillOpen, answer: await answered }).toEqual({ stillOpen: true, answer: true });
  });

  it("lets the next click through when Escape closes it after an earlier click inside it", async () => {
    const { confirmations } = mountOverWorlds();
    const underneath = screen.getByRole("button", { name: "Delete world" });
    const reached: string[] = [];
    underneath.addEventListener("click", () => reached.push("click"));
    const answered = ask(confirmations);
    const at = { clientX: 40, clientY: 40 };
    fireEvent.click(screen.getByRole("alertdialog"), { ...at, detail: 1 });
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyUp(document.body, { key: "Escape" });
    await act(async () => {});
    fireEvent.pointerDown(underneath, at);
    fireEvent.pointerUp(underneath, at);
    fireEvent.click(underneath, { ...at, detail: 1 });

    expect({ answer: await answered, reached }).toEqual({ answer: false, reached: ["click"] });
  });

  it("stays open when a press on the backdrop is released inside the dialog", async () => {
    const { confirmations } = mountOverWorlds();
    const answered = ask(confirmations);
    const dialog = screen.getByRole("alertdialog");
    const backdrop = dialog.parentElement;
    if (!backdrop) throw new Error("the confirmation has no backdrop");
    fireEvent.pointerDown(backdrop);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => dialog,
    });
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    const stillOpen = screen.queryByRole("alertdialog") !== null;
    fireEvent.pointerDown(backdrop, { clientX: 300, clientY: 300 });
    releaseOn(backdrop, { clientX: 300, clientY: 300 });
    fireEvent.click(backdrop, { clientX: 300, clientY: 300 });

    expect({ stillOpen, answer: await answered }).toEqual({ stillOpen: true, answer: false });
  });
});

describe("confirmations the editor asks for", () => {
  it("discards unsaved edits only once the builder confirms", async () => {
    const { editor, outcomes, confirmations } = services();
    const discard = vi.spyOn(editor, "discardUnsavedEdits").mockResolvedValue(true);
    const snapshot: EditorSnapshot = {
      ...editor.snapshot(),
      status: "ready",
      storageError: null,
      world: worldOf(editor, "failed"),
    };
    mount(confirmations, createElement(WorldMenu, { editor, snapshot, outcomes }));

    expect(
      await cancelThenConfirm(openDiscard, "Discard", () => discard.mock.calls.length),
    ).toEqual({
      afterCancel: 0,
      afterConfirm: 1,
    });
  });

  it("deletes an unloaded placement only once the builder confirms", async () => {
    const { editor, outcomes, confirmations } = services();
    const remove = vi.spyOn(editor, "removeUnloaded").mockImplementation(() => {});
    const snapshot: EditorSnapshot = {
      ...editor.snapshot(),
      status: "ready",
      unloaded: [
        {
          id: "placement 0",
          what: "3811",
          label: "3811 at stud 0, 0",
          at: { x: 0, y: 0, z: 0, layer: 0 },
        },
      ],
    };
    mount(confirmations, createElement(WorldMenu, { editor, snapshot, outcomes }));

    expect(
      await cancelThenConfirm(openUnloadedDelete, "Delete", () => remove.mock.calls.length),
    ).toEqual({
      afterCancel: 0,
      afterConfirm: 1,
    });
    expect(remove).toHaveBeenCalledWith("placement 0");
  });

  it("removes a kit only once the builder confirms", async () => {
    const { editor, confirmations } = services();
    const remove = vi.spyOn(editor, "removeKit").mockResolvedValue(true);
    const snapshot = {
      ...editor.snapshot(),
      status: "ready" as const,
      storageError: null,
      readOnly: false,
      kits: [{ id: "kit-1", name: "Depot", library: "personal" as const, placements: 3, track: 0 }],
    };
    mount(confirmations, createElement(KitLibrary, { editor, snapshot }));

    expect(
      await cancelThenConfirm(openKitRemove, "Remove", () => remove.mock.calls.length),
    ).toEqual({
      afterCancel: 0,
      afterConfirm: 1,
    });
    expect(remove).toHaveBeenCalledWith("kit-1");
  });

  it("replaces an unsaved world with an opened world file only once the builder confirms", async () => {
    const { editor, starters, confirmations, club } = services();
    const imported = vi.spyOn(editor, "importWorld").mockResolvedValue(true);
    const current = editor.snapshot();
    const snapshot: EditorSnapshot = {
      ...current,
      status: "ready",
      placements: 2,
      storageError: "The world couldn't be saved.",
      unsavedEdits: true,
      world: worldOf(editor, "failed"),
    };
    vi.spyOn(editor, "snapshot").mockReturnValue(snapshot);
    function Files() {
      const { picker } = useModelFilePicker(editor, club);
      return useFileCommands(editor, snapshot, starters, picker).elements;
    }
    mount(confirmations, createElement(Files));
    const input = screen.getByLabelText("Import a .brr.zip world");
    const open = (): void => {
      const file = new File([new Uint8Array([1, 2, 3])], "yard.brr.zip");
      fireEvent.change(input, { target: { files: [file] } });
    };

    expect(await cancelThenConfirm(open, "Replace", () => imported.mock.calls.length)).toEqual({
      afterCancel: 0,
      afterConfirm: 1,
    });
  });
});
