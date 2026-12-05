import {
  EDITOR,
  EDITOR_CAMERA,
  HOTBAR,
  mainThreadModules,
  OUTCOMES,
  PALETTE,
  PANEL_LAYOUT,
  PLAN_SERVICE,
  SHOWCASE,
  TRAIN_PLAY,
  type EditorOptions,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { ShellCommandId } from "@brr/client";
import { EditorCanvas } from "./editor-canvas.tsx";
import { EditorHud } from "./editor-panels.tsx";
import { useEditorSnapshot } from "./use-editor.ts";
import { controlTakesKey, useEditorKeys } from "./use-editor-keys.ts";

afterEach(cleanup);

const CANVAS_OPTIONS: EditorOptions = {
  api: "webgl2",
  pixelRatio: 1,
  look: { plastic: false, gtao: false, outlines: false, bevel: false, shadows: false, oit: false },
  tier: null,
};

function services() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return {
    editor: container.get(EDITOR),
    camera: container.get(EDITOR_CAMERA),
    play: container.get(TRAIN_PLAY),
    showcase: container.get(SHOWCASE),
    hotbar: container.get(HOTBAR),
    outcomes: container.get(OUTCOMES),
    paletteDrag: container.get(PALETTE).drag,
    thumbnails: container.get(PALETTE).thumbnails,
    panels: container.get(PANEL_LAYOUT),
    plans: container.get(PLAN_SERVICE),
  };
}

function hold(key: string, held: KeyboardEventInit, repeats: number): void {
  for (let i = 0; i <= repeats; i++) {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        repeat: i > 0,
        ...held,
      }),
    );
  }
}

function element(html: string): Element {
  document.body.innerHTML = html;
  const first = document.body.firstElementChild;
  if (!first) throw new Error(`no element in ${html}`);
  return first;
}

function StatsWithKeys({
  onShellCommand = () => {},
}: {
  readonly onShellCommand?: (id: ShellCommandId) => void;
}) {
  const {
    editor,
    camera,
    play,
    showcase,
    hotbar,
    outcomes,
    paletteDrag,
    thumbnails,
    panels,
    plans,
  } = services();
  function Panel() {
    const snapshot = useEditorSnapshot(editor);
    useEditorKeys(editor, camera, {
      play,
      showcase,
      hotbar,
      outcomes,
      onShellCommand,
      onShowcaseCommand: () => {},
      overlayOpen: false,
      closeOverlay: () => {},
    });
    return createElement(
      "div",
      null,
      createElement(EditorCanvas, {
        editor,
        camera,
        play,
        showcase,
        paletteDrag,
        options: CANVAS_OPTIONS,
      }),
      createElement(EditorHud, { editor, snapshot, panels, plans, thumbnails }),
    );
  }
  return createElement(Panel);
}

describe("editor keys and focused controls", () => {
  it("leaves Space to a focused section summary in the stats drawer, where the editor canvas would otherwise take it for panning", async () => {
    const user = userEvent.setup();
    render(createElement(StatsWithKeys));
    await user.click(screen.getByText("Stats"));
    const summary = screen.getByRole("group", { name: "Road joins" }).querySelector("summary");
    if (!summary) throw new Error("the Road joins section has no summary");
    const canvas = document.querySelector("canvas");
    if (!canvas) throw new Error("the editor canvas is not mounted");
    const pressSpace = (target: Element): boolean => {
      const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      target.dispatchEvent(space);
      const panning = canvas.dataset["space"] !== undefined;
      target.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
      return panning || space.defaultPrevented;
    };
    expect(pressSpace(document.body)).toBe(true);
    summary.focus();
    expect(pressSpace(summary)).toBe(false);
  });

  it("opens a dialog once for a held ? or Ctrl+K, however many times the key repeats", () => {
    const opened: ShellCommandId[] = [];
    render(createElement(StatsWithKeys, { onShellCommand: (id) => opened.push(id) }));
    hold("?", { shiftKey: true }, 5);
    hold("k", { ctrlKey: true }, 4);
    expect(opened).toEqual(["show-shortcuts", "open-palette"]);
  });

  it("leaves Space and Enter to buttons, checkboxes and summaries, and arrows to sliders", () => {
    expect(controlTakesKey(element('<input type="checkbox">'), " ")).toBe(true);
    expect(controlTakesKey(element("<button>Go</button>"), " ")).toBe(true);
    expect(controlTakesKey(element("<summary>Road joins</summary>"), " ")).toBe(true);
    expect(controlTakesKey(element("<button>Go</button>"), "Enter")).toBe(true);
    expect(controlTakesKey(element('<a href="#about">About</a>'), "Enter")).toBe(true);
    expect(controlTakesKey(element('<input type="range">'), "ArrowLeft")).toBe(true);
    expect(controlTakesKey(element("<button>Go</button>"), "ArrowLeft")).toBe(false);
    expect(controlTakesKey(element("<canvas></canvas>"), " ")).toBe(false);
    expect(controlTakesKey(element("<canvas></canvas>"), "Enter")).toBe(false);
    expect(controlTakesKey(document.body, " ")).toBe(false);
    expect(controlTakesKey(document.body, "Enter")).toBe(false);
  });
});

function KeysOnly() {
  const { editor, camera, play, showcase, hotbar, outcomes } = services();
  function Keys() {
    useEditorKeys(editor, camera, {
      play,
      showcase,
      hotbar,
      outcomes,
      onShellCommand: () => {},
      onShowcaseCommand: () => {},
      overlayOpen: false,
      closeOverlay: () => {},
    });
    return createElement("span", {
      "data-override": String(editor.snapshot().placementModeOverride),
    });
  }
  return { editor, outcomes, keys: createElement(Keys) };
}

function send(type: string, init: KeyboardEventInit): void {
  document.body.dispatchEvent(
    new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }),
  );
}

function movePointer(init: MouseEventInit): void {
  document.body.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, ...init }));
}

describe("holding Alt for the other placement mode", () => {
  it("flips the mode while Alt is held, never for AltGr, follows the pointer's Alt when a key event was missed, and releases on keyup, blur or unmount", () => {
    const { editor, keys } = KeysOnly();
    const { unmount } = render(keys);
    const held = (): boolean => editor.snapshot().placementModeOverride;
    send("keydown", { key: "Alt", altKey: true });
    const altDown = held();
    movePointer({ altKey: true });
    const pointerStillAlt = held();
    send("keyup", { key: "Alt" });
    const released = held();
    send("keydown", { key: "AltGraph", altKey: true, ctrlKey: true });
    movePointer({ altKey: true, ctrlKey: true });
    const altGraph = held();
    send("keyup", { key: "AltGraph" });
    movePointer({ altKey: true });
    const pointerWithAlt = held();
    movePointer({ altKey: false });
    const pointerWithoutAlt = held();
    send("keydown", { key: "Alt", altKey: true });
    window.dispatchEvent(new Event("blur"));
    const blurred = held();
    send("keydown", { key: "Alt", altKey: true });
    unmount();

    expect({
      altDown,
      pointerStillAlt,
      released,
      altGraph,
      pointerWithAlt,
      pointerWithoutAlt,
      blurred,
      unmounted: held(),
    }).toEqual({
      altDown: true,
      pointerStillAlt: true,
      released: false,
      altGraph: false,
      pointerWithAlt: true,
      pointerWithoutAlt: false,
      blurred: false,
      unmounted: false,
    });
  });
});
