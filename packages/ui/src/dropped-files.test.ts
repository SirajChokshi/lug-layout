import {
  CLUB_LIBRARY,
  EDITOR,
  INPUT_CONTROLLER,
  mainThreadModules,
  PALETTE,
  SHOWCASE,
} from "@brr/client";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { EditorCanvas } from "./editor-canvas.tsx";

afterEach(cleanup);

function layoutWithInventory() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  vi.spyOn(editor, "start").mockResolvedValue();
  const models = vi
    .spyOn(editor, "importModelFiles")
    .mockResolvedValue({ held: null, offered: 0, reported: Promise.resolve() });
  const map = vi.spyOn(editor, "openBlueBrickFile").mockResolvedValue(true);
  const onFilesDropped = vi.fn<() => void>();
  render(
    createElement(
      Fragment,
      null,
      createElement(EditorCanvas, {
        editor,
        club: container.get(CLUB_LIBRARY),
        input: container.get(INPUT_CONTROLLER),
        showcase: container.get(SHOWCASE),
        paletteDrag: container.get(PALETTE).drag,
        options: {
          api: "webgl2",
          pixelRatio: 1,
          look: {
            plastic: false,
            gtao: false,
            outlines: false,
            bevel: false,
            shadows: false,
            oit: false,
          },
          tier: null,
        },
        onFilesDropped,
      }),
      createElement("input", { type: "file", "aria-label": "Import Ada's inventory" }),
    ),
  );
  return { models, map, onFilesDropped };
}

function drop(target: Element, ...names: ReadonlyArray<string>): boolean {
  const files = names.map((name) => new File([name], name));
  const items = files.map((file) => ({
    kind: "file",
    getAsFile: () => file,
    webkitGetAsEntry: () => null,
  }));
  const event = createEvent.drop(target, { dataTransfer: { types: ["Files"], items, files } });
  fireEvent(target, event);
  return event.defaultPrevented;
}

it("leaves a file dropped on a file chooser to that chooser, and takes one dropped on the layout and closes the welcome card", async () => {
  const { models, onFilesDropped } = layoutWithInventory();

  const onChooser = drop(screen.getByLabelText("Import Ada's inventory"), "parts.csv");
  const afterChooser = [models.mock.calls.length, onFilesDropped.mock.calls.length];
  const onLayout = drop(screen.getByRole("application"), "shed.ldr");

  expect({ onChooser, afterChooser, onLayout }).toEqual({
    onChooser: false,
    afterChooser: [0, 0],
    onLayout: true,
  });
  expect(models.mock.calls.map(([files]) => files.map(({ name }) => name))).toEqual([["shed.ldr"]]);
  expect(onFilesDropped).toHaveBeenCalledOnce();
});

it("opens a BlueBrick map dropped with other files, and tells the editor which ones it left out", async () => {
  const { map } = layoutWithInventory();

  drop(screen.getByRole("application"), "shed.ldr", "club.bbm", "yard.bbm");

  await vi.waitFor(() => expect(map).toHaveBeenCalledOnce());
  expect(map).toHaveBeenCalledWith(expect.objectContaining({ name: "club.bbm" }), [
    "shed.ldr",
    "yard.bbm",
  ]);
});
