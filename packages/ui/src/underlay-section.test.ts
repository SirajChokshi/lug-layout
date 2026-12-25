import type { IUnderlayService } from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
