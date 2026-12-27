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

function showWhileSaving(initial: UnderlayView = STORED) {
  const listeners = new Set<() => void>();
  let view = initial;
  let refused = false;
  const waiting: Array<() => void> = [];
  const store = (patch: UnderlayPatch): void => {
    view = { ...view, record: { ...view.record, ...patch } };
    for (const listener of listeners) listener();
  };
  show({
    ...NO_UNDERLAY,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    view: () => view,
    edit: async (patch) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      if (refused) return [{ path: "underlay", message: "can't be edited" }];
      store(patch);
      return [];
    },
  });
  return {
    stored: () => view.record,
    store: (patch: UnderlayPatch) => act(() => store(patch)),
    settleNext: () => act(async () => waiting.shift()?.()),
    finishSave: () => act(async () => waiting.splice(0).forEach((settle) => settle())),
    refuseEdits: () => {
      refused = true;
    },
  };
}

function input(role: "slider" | "checkbox"): HTMLInputElement {
  const field = screen.getByRole(role);
  if (!(field instanceof HTMLInputElement)) throw new Error(`${role} isn't an input`);
  return field;
}

it("keeps every opacity step made while an earlier one waits to be stored, and goes back when one is refused", async () => {
  const underlay = showWhileSaving();
  const slider = input("slider");
  const stepUp = () =>
    fireEvent.change(slider, { target: { value: String(Number(slider.value) + 5) } });

  stepUp();
  stepUp();
  stepUp();
  expect(slider.value).toBe("65");
  await underlay.finishSave();
  expect({ shown: slider.value, stored: underlay.stored().opacity }).toEqual({
    shown: "65",
    stored: 65,
  });

  underlay.refuseEdits();
  stepUp();
  await underlay.finishSave();
  expect(slider.value).toBe("65");
});

it.each([false, true])(
  "shows each lock toggle at once while a save is pending, and goes back when one is refused (locked at first: %s)",
  async (locked) => {
    const underlay = showWhileSaving({ ...STORED, record: { ...STORED.record, locked } });
    const lock = input("checkbox");
    const toggled = [1, 2, 3].map(() => {
      fireEvent.click(lock);
      underlay.store({ x: underlay.stored().x + 1 });
      return lock.checked;
    });
    expect(toggled).toEqual([!locked, locked, !locked]);
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(remove.matches(":disabled")).toBe(!locked);
    await underlay.settleNext();
    await underlay.settleNext();
    expect({ shown: lock.checked, stored: underlay.stored().locked }).toEqual({
      shown: !locked,
      stored: locked,
    });
    await underlay.finishSave();
    expect({ shown: lock.checked, stored: underlay.stored().locked }).toEqual({
      shown: !locked,
      stored: !locked,
    });

    underlay.refuseEdits();
    fireEvent.click(lock);
    expect(lock.checked).toBe(locked);
    await underlay.finishSave();
    expect(lock.checked).toBe(!locked);

    const followed = [locked, !locked].map((next) => {
      underlay.store({ locked: next });
      return lock.checked;
    });
    expect(followed).toEqual([locked, !locked]);
  },
);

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
