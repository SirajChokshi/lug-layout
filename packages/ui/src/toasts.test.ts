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

function noticesShowing(first: ReadonlyArray<Notice>) {
  const listeners = new Set<() => void>();
  let shown = first;
  const notices: INotices = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notices: () => shown,
    dismiss: () => {},
  };
  const show = (next: ReadonlyArray<Notice>): void =>
    act(() => {
      shown = next;
      for (const listener of listeners) listener();
    });
  return { notices, show };
}

it("announces each note once, with what it offers, in a status that was in the page before any note, and leaves a warning to its alert", () => {
  const exported: Notice = { id: 1, tone: "note", text: 'Exported "Club loop" to Club-loop.mpd' };
  const offered: Notice = {
    id: 2,
    tone: "note",
    text: `${SIGNAL_BOX} is a new version of my-old-box.ldr.`,
    action: { label: "Update 2 placed copies", run: () => {} },
  };
  const warned: Notice = { id: 3, tone: "warn", text: "This copy is out of date" };
  const { notices, show } = noticesShowing([]);
  render(createElement(Toasts, { notices }));
  const status = screen.getByRole("status");
  const additions = new MutationObserver(() => {});
  additions.observe(status, { childList: true, subtree: true, characterData: true });
  const heard = () =>
    additions
      .takeRecords()
      .flatMap(({ addedNodes }) => [...addedNodes].map(({ textContent }) => textContent));

  const atFirst = status.textContent;
  show([exported]);
  const onExport = heard();
  show([exported, offered]);
  const onOffer = heard();
  show([offered, warned]);

  expect({ atFirst, onExport, onOffer, later: heard() }).toEqual({
    atFirst: "",
    onExport: ['Exported "Club loop" to Club-loop.mpd'],
    onOffer: [`${SIGNAL_BOX} is a new version of my-old-box.ldr. Update 2 placed copies`],
    later: [],
  });
  expect(status.getAttribute("aria-atomic")).toBe("false");
  expect(screen.getAllByRole("status")).toEqual([status]);
  expect(screen.getByRole("alert").textContent).toContain("This copy is out of date");
});

it("announces only that work started while its notice goes on to show the model being read and the seconds passed", () => {
  vi.useFakeTimers();
  const { notices, show } = noticesShowing([{ id: 1, tone: "progress", text: `Opening ${FILE}…` }]);
  render(createElement(Toasts, { notices }));
  const heardFirst = screen.getByRole("status").textContent;
  show([{ id: 1, tone: "progress", text: `Opening ${FILE}: reading ${SIGNAL_BOX}…` }]);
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
