import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu, type MenuItem } from "./menu.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ITEMS: ReadonlyArray<MenuItem> = [
  { action: "new", label: "New world", onSelect: () => {} },
  { action: "open", label: "Open a world", onSelect: () => {} },
  { action: "starters", label: "Starter worlds", onSelect: () => {} },
];
const WITH_THE_RING = { focusVisible: true };
const A_POINTER_CLICK = { detail: 1 };
const A_CLICK_FROM_THE_KEYBOARD = { detail: 0 };

function fileMenu(): HTMLElement {
  render(createElement(Menu, { label: "File", items: () => ITEMS }));
  return screen.getByRole("button", { name: "File" });
}

function lastFocus(): { readonly on: string | null; readonly how: unknown } {
  const focus = vi.mocked(HTMLElement.prototype.focus);
  const call = focus.mock.calls.length - 1;
  const on: unknown = focus.mock.contexts[call];
  return {
    on: on instanceof HTMLElement ? on.textContent : null,
    how: focus.mock.calls[call]?.[0],
  };
}

describe("a menu's focus ring, which Safari leaves off when code moves focus during a key press whose default is prevented", () => {
  it("asks for the ring on every item a key in the open menu moves focus to", () => {
    const button = fileMenu();
    fireEvent.click(button, A_POINTER_CLICK);
    vi.spyOn(HTMLElement.prototype, "focus");
    const menu = screen.getByRole("menu");
    const reached = ["ArrowDown", "ArrowUp", "End", "Home", "s"].map((key) => {
      fireEvent.keyDown(menu, { key });
      return lastFocus();
    });

    expect(reached).toEqual([
      { on: "Open a world", how: WITH_THE_RING },
      { on: "New world", how: WITH_THE_RING },
      { on: "Starter worlds", how: WITH_THE_RING },
      { on: "New world", how: WITH_THE_RING },
      { on: "Starter worlds", how: WITH_THE_RING },
    ]);
  });

  it("asks for the ring on the first item when the menu was opened from the keyboard, and not when it was opened by a pointer", () => {
    vi.spyOn(HTMLElement.prototype, "focus");
    const button = fileMenu();
    fireEvent.click(button, A_POINTER_CLICK);
    const byPointer = lastFocus();
    fireEvent.click(button, A_POINTER_CLICK);
    fireEvent.click(button, A_CLICK_FROM_THE_KEYBOARD);
    const byEnter = lastFocus();
    fireEvent.click(button, A_POINTER_CLICK);
    fireEvent.keyDown(button, { key: "ArrowDown" });
    const byArrow = lastFocus();

    expect({ byPointer, byEnter, byArrow }).toEqual({
      byPointer: { on: "New world", how: {} },
      byEnter: { on: "New world", how: WITH_THE_RING },
      byArrow: { on: "New world", how: WITH_THE_RING },
    });
  });

  it("asks for the ring on the menu's button when Escape or a key-pressed item closes the menu, and not when a pointer picks an item", () => {
    vi.spyOn(HTMLElement.prototype, "focus");
    const button = fileMenu();
    fireEvent.click(button, A_POINTER_CLICK);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const afterEscape = lastFocus();
    fireEvent.click(button, A_POINTER_CLICK);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open a world" }), A_POINTER_CLICK);
    const afterPointerPick = lastFocus();
    fireEvent.click(button, A_POINTER_CLICK);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Open a world" }),
      A_CLICK_FROM_THE_KEYBOARD,
    );
    const afterKeyPick = lastFocus();

    expect({ afterEscape, afterPointerPick, afterKeyPick }).toEqual({
      afterEscape: { on: "File", how: WITH_THE_RING },
      afterPointerPick: { on: "File", how: {} },
      afterKeyPick: { on: "File", how: WITH_THE_RING },
    });
  });
});
