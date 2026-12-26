import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { TrainRename } from "./train-rename.tsx";

afterEach(cleanup);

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
