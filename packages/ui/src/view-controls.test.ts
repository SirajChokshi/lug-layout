import {
  EDITOR,
  EDITOR_CAMERA,
  commandSpec,
  mainThreadModules,
  type IEditorCamera,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ViewControls } from "./view-controls.tsx";

afterEach(cleanup);

function shown(riding: boolean): IEditorCamera {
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
    createElement(ViewControls, {
      editor: container.get(EDITOR),
      camera,
      snapshot: container.get(EDITOR).snapshot(),
      compact: false,
      riding,
      showcaseOn: false,
      onShowcaseCommand: () => undefined,
    }),
  );
  return camera;
}

function buttonsOff(): ReadonlyArray<string | null> {
  fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
  const actions = Array.from(document.querySelectorAll("button:disabled"), (button) =>
    button.getAttribute("data-action"),
  );
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  return actions;
}

it("names the zoom menu's item for framing the selection after the command it runs, with its key, as the selection panel, the HUD and the shortcut sheet do", () => {
  shown(false);
  fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
  const item = screen.getByRole("menuitem", { name: `${commandSpec("focus").title} F` });

  expect(item.getAttribute("data-action")).toBe("focus");
});

it("switches off what Chase and Cab would undo at once, orbit, fit all and the zoom steps, and gives fit all and zoom back in the 2D plan", () => {
  const camera = shown(true);
  const in3d = buttonsOff();
  act(() => camera.setMode("plan"));
  const inPlan = buttonsOff();

  expect({ in3d, inPlan }).toEqual({
    in3d: ["orbit", "fit-all", "toggle-showcase", "zoom-in", "zoom-out", "fit-all", "focus"],
    inPlan: ["orbit", "toggle-shadows", "toggle-showcase", "focus"],
  });
});
