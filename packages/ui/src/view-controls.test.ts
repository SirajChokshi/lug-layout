import {
  EDITOR,
  EDITOR_CAMERA,
  PLAN_TRACK_HEIGHTS,
  TRAIN_PLAY,
  commandSpec,
  mainThreadModules,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ToolStatus } from "./tool-hud.tsx";
import { ViewControls } from "./view-controls.tsx";

afterEach(cleanup);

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
