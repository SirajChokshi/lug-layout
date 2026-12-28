import type { INotices, Notice } from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Toasts } from "./toasts.tsx";

const NOTE_SHOWN_MS = 8000;
const LONG_READ_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

class ShownNotices implements INotices {
  private shown: ReadonlyArray<Notice>;
  private readonly listeners = new Set<() => void>();

  constructor(shown: ReadonlyArray<Notice>) {
    this.shown = shown;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notices(): ReadonlyArray<Notice> {
    return this.shown;
  }

  dismiss(id: number): void {
    this.shown = this.shown.filter((notice) => notice.id !== id);
    for (const listener of this.listeners) listener();
  }
}

function pass(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function shownTexts(): ReadonlyArray<string> {
  return [...document.querySelectorAll('.toast[data-tone="note"] p')].map(
    ({ textContent }) => textContent ?? "",
  );
}

it("leaves a note alone after its 8 seconds while the pointer rests on its Dismiss button, the one part of a note the pointer can't pass through, and gives it a fresh 8 seconds once the pointer leaves", () => {
  render(
    createElement(Toasts, {
      notices: new ShownNotices([{ id: 1, tone: "note", text: "Undo history starts again" }]),
    }),
  );

  const dismiss = screen.getByRole("button", { name: "Dismiss" });

  pass(NOTE_SHOWN_MS - 1);
  fireEvent.pointerEnter(dismiss);
  pass(LONG_READ_MS);
  const whileRead = shownTexts();
  fireEvent.pointerLeave(dismiss);
  pass(NOTE_SHOWN_MS - 1);
  const justBefore = shownTexts();
  pass(1);

  expect({ whileRead, justBefore, after: shownTexts() }).toEqual({
    whileRead: ["Undo history starts again"],
    justBefore: ["Undo history starts again"],
    after: [],
  });
});

it("keeps a note, and the keyboard's place on its Dismiss button, for as long as the focus is in it, and lets it go 8 seconds after the focus moves on", () => {
  render(
    createElement(
      "div",
      null,
      createElement(Toasts, {
        notices: new ShownNotices([{ id: 1, tone: "note", text: "Undo history starts again" }]),
      }),
      createElement("button", { type: "button" }, "Elsewhere"),
    ),
  );
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });

  pass(NOTE_SHOWN_MS - 1);
  act(() => dismiss.focus());
  pass(LONG_READ_MS);
  const whileFocused = { shown: shownTexts(), focusOnDismiss: document.activeElement === dismiss };
  act(() => elsewhere.focus());
  pass(NOTE_SHOWN_MS - 1);
  const justBefore = shownTexts();
  pass(1);

  expect({ whileFocused, justBefore, after: shownTexts() }).toEqual({
    whileFocused: { shown: ["Undo history starts again"], focusOnDismiss: true },
    justBefore: ["Undo history starts again"],
    after: [],
  });
});

it("still clears a note nobody points at or focuses after 8 seconds, and never clears a warning on its own", () => {
  render(
    createElement(Toasts, {
      notices: new ShownNotices([
        { id: 1, tone: "note", text: "Undo history starts again" },
        { id: 2, tone: "warn", text: "This copy is out of date" },
      ]),
    }),
  );

  pass(NOTE_SHOWN_MS - 1);
  const justBefore = shownTexts();
  pass(1 + LONG_READ_MS);

  expect({
    justBefore,
    after: shownTexts(),
    warnings: screen.getAllByRole("alert").map((toast) => toast.querySelector("p")?.textContent),
  }).toEqual({
    justBefore: ["Undo history starts again"],
    after: [],
    warnings: ["This copy is out of date"],
  });
});
