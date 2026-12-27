import type { IUnderlayService, UnderlayPatch, UnderlayView } from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { UnderlaySection } from "./underlay-section.tsx";

beforeEach(() => {
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: ({ name }: File) => `blob:${name}` },
    revokeObjectURL: { configurable: true, value: () => undefined },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(cleanup);

const NO_UNDERLAY: IUnderlayService = {
  subscribe: () => () => undefined,
  view: () => null,
  imageIssue: async () => null,
  edit: async () => [],
  remove: async () => [],
};

const STORED: UnderlayView = {
  record: {
    image: "0".repeat(64),
    from: [0, 0],
    to: [100, 0],
    distanceMm: 1000,
    x: 0,
    z: 0,
    opacity: 50,
    locked: false,
  },
  name: "hall.png",
  image: new Blob([]),
  mmPerPixel: 10,
  undrawn: null,
};

function show(underlay: IUnderlayService): void {
  render(createElement(UnderlaySection, { underlay, readOnly: false }));
}

function choose(name: string, read: Promise<ArrayBuffer>): void {
  const file = new File([], name);
  Object.defineProperty(file, "arrayBuffer", { value: () => read });
  fireEvent.change(screen.getByLabelText("Choose a PNG or JPEG floor plan"), {
    target: { files: [file] },
  });
}

function pictureToScale(): string | null {
  return screen.queryByAltText("The floor plan")?.getAttribute("src") ?? null;
}

it("scales the floor plan chosen last, even when an earlier, slower file finishes reading after it", async () => {
  const slow = Promise.withResolvers<ArrayBuffer>();
  show(NO_UNDERLAY);
  choose("slow.png", slow.promise);
  await act(async () => choose("quick.png", Promise.resolve(new ArrayBuffer(0))));
  expect(pictureToScale()).toBe("blob:quick.png");

  await act(async () => slow.resolve(new ArrayBuffer(0)));
  expect(pictureToScale()).toBe("blob:quick.png");
});

it("scales a floor plan by the width of the whole picture when no point is clicked, so it needs no mouse", async () => {
  const edits: UnderlayPatch[] = [];
  show({
    ...NO_UNDERLAY,
    edit: async (patch) => {
      edits.push(patch);
      return [];
    },
  });
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff).buffer;
  await act(async () => choose("hall.jpg", Promise.resolve(jpeg)));
  const picture = screen.getByAltText("The floor plan");
  Object.defineProperties(picture, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
  await act(async () => fireEvent.load(picture));
  const field = screen.getByRole("spinbutton");
  const label = field.closest("label")?.textContent;
  fireEvent.change(field, { target: { value: "10" } });
  fireEvent.keyDown(field, { key: "Enter" });

  expect({ label, edits }).toEqual({
    label: "Width of the whole picture",
    edits: [{ from: [0, 0], to: [400, 0], distanceMm: 10000 }],
  });
});

it("names a floor plan whose file can't be read, and takes it once it can", async () => {
  show(NO_UNDERLAY);
  await act(async () => choose("moved.png", Promise.reject(new Error("not found"))));
  expect({
    named: document.querySelector("[data-underlay-problem]")?.textContent?.includes("moved.png"),
    picture: pictureToScale(),
  }).toEqual({ named: true, picture: null });

  await act(async () => choose("moved.png", Promise.resolve(new ArrayBuffer(0))));
  expect({
    problem: document.querySelector("[data-underlay-problem]"),
    picture: pictureToScale(),
  }).toEqual({ problem: null, picture: "blob:moved.png" });
});

it("keeps every opacity step made while an earlier one waits to be stored, and goes back when one is refused", async () => {
  const listeners = new Set<() => void>();
  let view = STORED;
  let refused = false;
  let saving = Promise.withResolvers<void>();
  show({
    ...NO_UNDERLAY,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    view: () => view,
    edit: async (patch) => {
      await saving.promise;
      if (refused) return [{ path: "underlay", message: "can't be edited" }];
      view = { ...view, record: { ...view.record, ...patch } };
      for (const listener of listeners) listener();
      return [];
    },
  });
  const slider = screen.getByRole("slider");
  if (!(slider instanceof HTMLInputElement)) throw new Error("opacity isn't an input");
  const stepUp = () =>
    fireEvent.change(slider, { target: { value: String(Number(slider.value) + 5) } });

  stepUp();
  stepUp();
  stepUp();
  expect(slider.value).toBe("65");
  await act(async () => saving.resolve());
  expect({ shown: slider.value, stored: view.record.opacity }).toEqual({ shown: "65", stored: 65 });

  refused = true;
  saving = Promise.withResolvers<void>();
  stepUp();
  await act(async () => saving.resolve());
  expect(slider.value).toBe("65");
});

it("closes the scale dialog once Enter applies the scale, with Rescale focused but not pressed again by that Enter", async () => {
  const user = userEvent.setup();
  const edits: UnderlayPatch[] = [];
  show({
    ...NO_UNDERLAY,
    view: () => STORED,
    edit: async (patch) => {
      edits.push(patch);
      return [];
    },
  });
  const rescale = screen.getByRole("button", { name: "Rescale" });
  rescale.focus();
  await user.keyboard("{Enter}");
  const opened = pictureToScale() !== null;
  screen.getByLabelText("Distance between them").focus();
  await user.keyboard("{Enter}");

  expect({
    opened,
    open: pictureToScale() !== null,
    focusBack: document.activeElement === rescale,
    edits,
  }).toEqual({
    opened: true,
    open: false,
    focusBack: true,
    edits: [{ from: [0, 0], to: [100, 0], distanceMm: 1000 }],
  });
});
