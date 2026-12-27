import type { IUnderlayService, UnderlayPatch } from "@brr/client";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { UnderlaySection } from "./underlay-section.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("picks points in the pixels a floor plan decodes to when its resolution tag shows it at half size", async () => {
  vi.stubGlobal("createImageBitmap", async () => ({ width: 400, height: 300, close: () => {} }));
  const edits: UnderlayPatch[] = [];
  const underlay: IUnderlayService = {
    subscribe: () => () => {},
    view: () => null,
    imageIssue: async () => null,
    edit: async (patch) => {
      edits.push(patch);
      return [];
    },
    remove: async () => [],
  };
  render(createElement(UnderlaySection, { underlay, readOnly: false }));
  fireEvent.change(screen.getByLabelText("Choose a PNG or JPEG floor plan"), {
    target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff])], "hall.jpg")] },
  });
  const picture = await screen.findByAltText("The floor plan");
  Object.defineProperties(picture, {
    naturalWidth: { value: 200 },
    naturalHeight: { value: 150 },
    getBoundingClientRect: { value: () => new DOMRect(0, 0, 100, 75) },
  });
  fireEvent.load(picture);
  await waitFor(() => expect(picture.style.visibility).toBe(""));

  fireEvent.click(picture, { clientX: 10, clientY: 15 });
  fireEvent.click(picture, { clientX: 90, clientY: 15 });
  fireEvent.change(screen.getByLabelText("Distance between them"), { target: { value: "8" } });
  fireEvent.click(screen.getByText("Apply"));

  expect(edits).toEqual([{ from: [40, 60], to: [360, 60], distanceMm: 8000 }]);
});
