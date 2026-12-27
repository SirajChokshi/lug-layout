import { INPUT_CONTROLLER, mainThreadModules, type InputShell } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { LAYOUT_ID } from "./skip-links.tsx";
import { TrainRename } from "./train-rename.tsx";
import { useEditorInput } from "./use-editor-input.ts";

afterEach(cleanup);

const SHELL: InputShell = {
  runShellCommand: () => {},
  savePicture: () => {},
  overlayOpen: () => false,
  devCommands: () => false,
  closeOverlay: () => {},
  focusLayout: () => {},
};

const renameButton = () => screen.getByRole("button", { name: /^Rename /u });

const nameField = () => screen.getByRole("textbox", { name: /^New name for /u });

it("keeps key presses inside the rename form but lets key releases reach the editor", () => {
  const reached: string[] = [];
  const listen = (event: KeyboardEvent) => reached.push(`${event.type} ${event.key}`);
  window.addEventListener("keydown", listen);
  window.addEventListener("keyup", listen);
  try {
    render(
      createElement(TrainRename, {
        train: 1,
        name: "my-log-train.ldr",
        named: false,
        disabled: false,
        onRename: () => {},
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Rename /u }));
    const field = screen.getByRole("textbox", { name: /^New name for /u });
    field.focus();
    for (const key of ["e", " "]) {
      fireEvent.keyDown(field, { key });
      fireEvent.keyUp(field, { key });
    }
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.keyDown(save, { key: "e" });
    fireEvent.keyUp(save, { key: " " });
  } finally {
    window.removeEventListener("keydown", listen);
    window.removeEventListener("keyup", listen);
  }

  expect(reached).toEqual(["keyup e", "keyup  ", "keyup  "]);
});

it("gives focus back to Rename when the form it opened from the keyboard is saved or left", () => {
  render(
    createElement(TrainRename, {
      train: 1,
      name: "my-log-train.ldr",
      named: false,
      disabled: false,
      onRename: () => {},
    }),
  );
  renameButton().focus();
  fireEvent.click(renameButton());
  fireEvent.keyDown(nameField(), { key: "Escape" });
  const afterEscape = document.activeElement === renameButton();
  fireEvent.click(renameButton());
  fireEvent.submit(nameField());
  const afterSave = document.activeElement === renameButton();

  expect({ afterEscape, afterSave }).toEqual({ afterEscape: true, afterSave: true });
});

it("gives focus to the layout, not to Rename, when the form it opened with the mouse is saved or left, so Space goes on driving the train", async () => {
  const user = userEvent.setup();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const input = container.get(INPUT_CONTROLLER);
  function Trains() {
    useEditorInput(input, SHELL);
    return createElement(
      "section",
      null,
      createElement("div", { id: LAYOUT_ID, tabIndex: -1 }, "Layout"),
      createElement(TrainRename, {
        train: 1,
        name: "my-log-train.ldr",
        named: false,
        disabled: false,
        onRename: () => {},
      }),
    );
  }
  render(createElement(Trains));
  const focusAfter = async (keys: string) => {
    await user.click(renameButton());
    await user.keyboard(keys);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return document.activeElement?.textContent;
  };

  expect({
    saved: await focusAfter("Express{Enter}"),
    left: await focusAfter("Express{Escape}"),
    cancelled: await focusAfter("Express{Tab}{Tab}{Enter}"),
  }).toEqual({ saved: "Layout", left: "Layout", cancelled: "Layout" });
});
