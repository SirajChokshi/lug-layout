import type { IPaletteThumbnails, PaletteThumbnailsView } from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Thumbnail, ThumbnailsContext } from "./thumbnail.tsx";

const WALL = "my-wall.ldr";
const GATE = "my-gate.ldr";
const GATE_PREVIEW = "data:image/png;base64,iVBORw0KGgo=";

class UnseenObserver {
  observe(): void {}
  disconnect(): void {}
}

function drawnAs(view: PaletteThumbnailsView): IPaletteThumbnails {
  return { subscribe: () => () => {}, snapshot: () => view, request: () => {} };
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
