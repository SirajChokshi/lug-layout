import type { IPaletteThumbnails, PaletteThumbnailsView } from "@brr/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Thumbnail, ThumbnailsContext } from "./thumbnail.tsx";

const WALL = "my-wall.ldr";
const GATE = "my-gate.ldr";
const GATE_PREVIEW = "data:image/png;base64,iVBORw0KGgo=";
const OVAL = "track-blueprint:oval:ldraw:74746";
const OVAL_SKETCH = "data:image/svg+xml,%3Csvg%3E%3C%2Fsvg%3E";
const OVAL_PREVIEW = "data:image/png;base64,iVBORw0KGgp=";

class UnseenObserver {
  observe(): void {}
  disconnect(): void {}
}

function shown(): string | null | undefined {
  return document.querySelector("img.palette-thumb")?.getAttribute("src");
}

function drawnAs(view: PaletteThumbnailsView): IPaletteThumbnails {
  return { subscribe: () => () => {}, snapshot: () => view, request: () => () => {} };
}

beforeEach(() => vi.stubGlobal("IntersectionObserver", UnseenObserver));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows a model whose preview couldn't be drawn as not drawn, beside a drawn one", () => {
  const thumbnails = drawnAs({ urls: new Map([[GATE, GATE_PREVIEW]]), failed: new Set([WALL]) });
  render(
    createElement(
      ThumbnailsContext,
      { value: thumbnails },
      createElement(Thumbnail, { item: { id: WALL, thumbnail: null } }),
      createElement(Thumbnail, { item: { id: GATE, thumbnail: null } }),
    ),
  );

  expect({
    notDrawn: screen.getByRole("img", { name: "Couldn't draw a preview" }).dataset["thumbFailed"],
    drawn: document.querySelector(`img[data-thumb="${GATE}"]`)?.getAttribute("src"),
  }).toEqual({ notDrawn: WALL, drawn: GATE_PREVIEW });
});

it("shows a blueprint's plan sketch in its tile while its picture hasn't been drawn, and the picture once it has", () => {
  const oval = { id: OVAL, thumbnail: null, planSketch: OVAL_SKETCH };
  const tile = (view: PaletteThumbnailsView) =>
    createElement(
      ThumbnailsContext,
      { value: drawnAs(view) },
      createElement(Thumbnail, { item: oval }),
    );

  const { rerender } = render(tile({ urls: new Map(), failed: new Set() }));
  const waiting = shown();
  rerender(tile({ urls: new Map([[OVAL, OVAL_PREVIEW]]), failed: new Set() }));

  expect({ waiting, drawn: shown() }).toEqual({ waiting: OVAL_SKETCH, drawn: OVAL_PREVIEW });
});

it("asks for a preview while its row is in view and lets go of it when the row scrolls away", () => {
  const observers: ViewObserver[] = [];
  class ViewObserver {
    constructor(private readonly report: IntersectionObserverCallback) {
      observers.push(this);
    }
    observe(): void {}
    disconnect(): void {}
    show(isIntersecting: boolean): void {
      act(() =>
        this.report(
          [{ isIntersecting } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        ),
      );
    }
  }
  vi.stubGlobal("IntersectionObserver", ViewObserver);
  const calls: string[] = [];
  const thumbnails: IPaletteThumbnails = {
    ...drawnAs({ urls: new Map(), failed: new Set() }),
    request: (id) => {
      calls.push(`show ${id}`);
      return () => calls.push(`hide ${id}`);
    },
  };
  render(
    createElement(
      ThumbnailsContext,
      { value: thumbnails },
      createElement(Thumbnail, { item: { id: WALL, thumbnail: null } }),
    ),
  );
  const row = observers.at(-1);
  row?.show(true);
  row?.show(false);
  row?.show(true);

  expect(calls).toEqual([`show ${WALL}`, `hide ${WALL}`, `show ${WALL}`]);
});
