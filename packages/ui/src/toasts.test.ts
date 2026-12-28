import type { INotices, Notice } from "@brr/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Toasts } from "./toasts.tsx";

const FILE = "club-loop.brr.zip";
const SIGNAL_BOX = "my-signal-box.ldr";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("announces only that work started while its notice goes on to show the model being read and the seconds passed", () => {
  vi.useFakeTimers();
  const listeners = new Set<() => void>();
  let shown: ReadonlyArray<Notice> = [{ id: 1, tone: "progress", text: `Opening ${FILE}…` }];
  const notices: INotices = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notices: () => shown,
    dismiss: () => {},
  };
  render(createElement(Toasts, { notices }));
  const heardFirst = screen.getByRole("status").textContent;
  act(() => {
    shown = [{ id: 1, tone: "progress", text: `Opening ${FILE}: reading ${SIGNAL_BOX}…` }];
    for (const listener of listeners) listener();
  });
  act(() => {
    vi.advanceTimersByTime(5000);
  });

  expect({
    heardFirst,
    heardLater: screen.getByRole("status").textContent,
    showsModel: screen.getByRole("region").textContent.includes(`reading ${SIGNAL_BOX}… 5 s`),
  }).toEqual({
    heardFirst: `Opening ${FILE}…`,
    heardLater: `Opening ${FILE}…`,
    showsModel: true,
  });
});
