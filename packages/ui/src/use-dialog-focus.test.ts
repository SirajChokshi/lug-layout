import {
  EDITOR,
  INPUT_CONTROLLER,
  mainThreadModules,
  PALETTE,
  CLUB_LIBRARY,
  SHOWCASE,
  type EditorOptions,
  type InputShell,
} from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { EditorCanvas } from "./editor-canvas.tsx";
import { ShortcutSheet } from "./shortcut-sheet.tsx";
import { useEditorInput } from "./use-editor-input.ts";

afterEach(cleanup);

const CANVAS_OPTIONS: EditorOptions = {
  api: "webgl2",
  pixelRatio: 1,
  look: { plastic: false, gtao: false, outlines: false, bevel: false, shadows: false, oit: false },
  tier: null,
};

const SHELL: InputShell = {
  runShellCommand: () => {},
  savePicture: () => {},
  overlayOpen: () => false,
  devCommands: () => false,
  closeOverlay: () => {},
  focusLayout: () => {},
};

function Editor() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const input = container.get(INPUT_CONTROLLER);
  const paletteDrag = container.get(PALETTE).drag;
  const showcase = container.get(SHOWCASE);
  function WithSheet() {
    useEditorInput(input, SHELL);
    const [open, setOpen] = useState(false);
    return createElement(
      "div",
      null,
      createElement(EditorCanvas, {
        editor,
        input,
        club: container.get(CLUB_LIBRARY),
        showcase,
        paletteDrag,
        options: CANVAS_OPTIONS,
        onFilesDropped: () => {},
      }),
      createElement("button", { type: "button", onClick: () => setOpen(true) }, "Shortcuts"),
      createElement("button", { type: "button" }, "Play"),
      open && createElement(ShortcutSheet, { onClose: () => setOpen(false) }),
    );
  }
  return createElement(WithSheet);
}

function sheets(...keys: ReadonlyArray<string>) {
  return createElement(
    "div",
    null,
    createElement("button", { type: "button" }, "File"),
    ...keys.map((key) => createElement(ShortcutSheet, { key, onClose: () => {} })),
  );
}

function layoutCanvas(): HTMLCanvasElement {
  const canvas = document.querySelector("canvas");
  if (!canvas) throw new Error("the editor canvas is not mounted");
  return canvas;
}

describe("dialog focus", () => {
  it("keeps Tab inside an open dialog, then gives focus back to a control opened from the keyboard, or to the layout after a click", async () => {
    const user = userEvent.setup();
    render(createElement(Editor));
    const opener = screen.getByRole("button", { name: "Shortcuts" });
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    const openedOn = document.activeElement;
    await user.tab();
    await user.tab();
    const afterTabs = document.activeElement;
    await user.tab({ shift: true });
    const afterShiftTab = document.activeElement;
    await user.keyboard("{Enter}");
    const afterKeyboardOpen = document.activeElement;
    await user.click(opener);
    await user.keyboard("{Enter}");
    const afterClickOpen = document.activeElement;

    expect({
      openedInside: dialog.contains(openedOn),
      tabsStayInside: dialog.contains(afterTabs),
      shiftTabStaysInside: dialog.contains(afterShiftTab),
      afterKeyboardOpen: afterKeyboardOpen === opener,
      afterClickOpen: afterClickOpen === layoutCanvas(),
    }).toEqual({
      openedInside: true,
      tabsStayInside: true,
      shiftTabStaysInside: true,
      afterKeyboardOpen: true,
      afterClickOpen: true,
    });
  });

  it("leaves focus in a dialog that opened over it when the one below closes", () => {
    const { rerender } = render(sheets());
    screen.getByRole("button", { name: "File" }).focus();
    rerender(sheets("below"));
    rerender(sheets("below", "above"));
    rerender(sheets("above"));

    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  it("gives focus back to a control focused from script right after a click on another control, before that press has settled", async () => {
    const user = userEvent.setup();
    render(createElement(Editor));
    const opener = screen.getByRole("button", { name: "Shortcuts" });
    const clicked = screen.getByRole("button", { name: "Play" });
    fireEvent.pointerDown(clicked);
    fireEvent.pointerUp(clicked);
    opener.focus();
    await user.keyboard("{Enter}");
    const opened = screen.queryByRole("dialog", { name: "Keyboard shortcuts" }) !== null;
    await user.keyboard("{Enter}");

    expect({ opened, focusBack: document.activeElement === opener }).toEqual({
      opened: true,
      focusBack: true,
    });
  });
});
