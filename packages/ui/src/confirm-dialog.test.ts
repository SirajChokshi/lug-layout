import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { askToConfirm, ConfirmHost } from "./confirm-dialog.tsx";

afterEach(cleanup);

const REQUEST = { title: 'Delete "World 1"?', detail: "This can't be undone.", action: "Delete" };

function mountOverWorlds() {
  render(
    createElement(
      "div",
      null,
      createElement(
        "section",
        { role: "dialog", "aria-modal": "true", "aria-label": "Worlds", tabIndex: -1 },
        createElement("button", { type: "button" }, "Delete world"),
      ),
      createElement(ConfirmHost),
    ),
  );
  return screen.getByRole("dialog", { name: "Worlds" });
}

function ask(): Promise<boolean> {
  let answer: Promise<boolean> = Promise.resolve(false);
  act(() => {
    answer = askToConfirm(REQUEST);
  });
  return answer;
}

describe("confirmation dialog", () => {
  it("keeps keys and dropped files from reaching the editor while it asks, and cancels on Escape wherever focus is", async () => {
    mountOverWorlds();
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent): void => {
      reached.push(event.key);
    };
    const onDrop = (): void => {
      reached.push("drop");
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("drop", onDrop);
    const answer = ask();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "o", ctrlKey: true });
    fireEvent(window, new Event("drop", { bubbles: true, cancelable: true }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyUp(document.body, { key: "Escape" });
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("drop", onDrop);

    expect({ answer: await answer, reached, open: screen.queryByRole("alertdialog") }).toEqual({
      answer: false,
      reached: [],
      open: null,
    });
  });

  it("swallows the repeats of a held Escape after it cancels, and gives focus back to the dialog underneath", async () => {
    const worlds = mountOverWorlds();
    const opener = screen.getByRole("button", { name: "Delete world" });
    opener.focus();
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent): void => {
      reached.push(event.key);
    };
    window.addEventListener("keydown", onKey);
    ask();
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
    mountOverWorlds();
    const opener = screen.getByRole("button", { name: "Delete world" });
    opener.focus();
    fireEvent.keyDown(opener, { key: "Enter", code: "Enter" });
    const answer = ask();
    const backdrop = screen.getByRole("alertdialog").parentElement;
    if (!backdrop) throw new Error("the confirmation has no backdrop");
    fireEvent.pointerDown(backdrop);
    const openAfterPress = screen.queryByRole("alertdialog") !== null;
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    const reached: string[] = [];
    const onKey = (event: KeyboardEvent): void => {
      reached.push(event.key);
    };
    window.addEventListener("keydown", onKey);
    fireEvent.keyDown(opener, { key: "Enter", code: "Enter", repeat: true });
    fireEvent.keyUp(opener, { key: "Enter", code: "Enter" });
    window.removeEventListener("keydown", onKey);

    expect({ openAfterPress, answer: await answer, reached }).toEqual({
      openAfterPress: true,
      answer: false,
      reached: [],
    });
  });
});
