import {
  EDITOR,
  EDITOR_CAMERA,
  PLAN_TRACK_HEIGHTS,
  TOOL_TIPS,
  TRAIN_PLAY,
  commandSpec,
  mainThreadModules,
  type EditorSnapshot,
  type ShellMode,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ToolStatus } from "./tool-hud.tsx";
import { ViewControls } from "./view-controls.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("names the zoom menu's item for framing the selection after the command it runs, with its key, as the selection panel, the HUD and the shortcut sheet do", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  render(
    createElement(ViewControls, {
      editor: container.get(EDITOR),
      camera: container.get(EDITOR_CAMERA),
      trackHeights: container.get(PLAN_TRACK_HEIGHTS),
      play: container.get(TRAIN_PLAY),
      snapshot: container.get(EDITOR).snapshot(),
      compact: false,
      showcaseOn: false,
      onShowcaseCommand: () => undefined,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
  const item = screen.getByRole("menuitem", { name: `${commandSpec("focus").title} F` });

  expect(item.getAttribute("data-action")).toBe("focus");
});

function rightDrag(): string | null | undefined {
  return screen.getByText("Right-drag").nextElementSibling?.textContent;
}

it("says what a right-drag does in the view that is showing: orbit in 3D, pan in the 2D plan", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const camera = container.get(EDITOR_CAMERA);
  render(
    createElement(ToolStatus, {
      snapshot: { ...container.get(EDITOR).snapshot(), status: "ready" },
      play: container.get(TRAIN_PLAY).snapshot(),
      shellMode: "build",
      toolTips: {
        subscribe: () => () => undefined,
        shown: () => null,
        enter: () => undefined,
        dismiss: () => undefined,
      },
      welcomeOpen: false,
      camera,
      onTryAgain: () => undefined,
      onToggleSeated: () => undefined,
    }),
  );
  const inOrbit = rightDrag();
  act(() => camera.setMode("plan"));
  const inPlan = rightDrag();
  act(() => camera.setMode("orbit"));

  expect({ inOrbit, inPlan, back: rightDrag() }).toEqual({
    inOrbit: "orbit",
    inPlan: "pan",
    back: "orbit",
  });
});

it("gives the first-use tip for the step at hand: click to set a held table type down, drag to draw a table once none is held, and press Forward in Play, where a train is already chosen", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const firstTip = (armedTable: EditorSnapshot["armedTable"], shellMode: ShellMode) => {
    const { container: shown, unmount } = render(
      createElement(ToolStatus, {
        snapshot: {
          ...container.get(EDITOR).snapshot(),
          status: "ready",
          mode: "table",
          armedTable,
        },
        play: container.get(TRAIN_PLAY).snapshot(),
        shellMode,
        toolTips: container.get(TOOL_TIPS),
        welcomeOpen: false,
        camera: container.get(EDITOR_CAMERA),
        onTryAgain: () => undefined,
        onToggleSeated: () => undefined,
      }),
    );
    const tip = shown.querySelector(".tool-first-tip-text")?.textContent;
    unmount();
    return tip;
  };
  const clubTable: EditorSnapshot["armedTable"] = {
    typeId: 0,
    turn: 0,
    name: "Club table",
    widthMm: 1800,
    depthMm: 750,
  };

  expect({
    held: firstTip(clubTable, "plan"),
    none: firstTip(null, "plan"),
    play: firstTip(null, "play"),
  }).toEqual({
    held: "Click to set it down.",
    none: "Drag to draw a table.",
    play: "Press Forward to drive the train.",
  });
});
