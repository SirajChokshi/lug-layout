import { EDITOR, EDITOR_CAMERA, commandSpec, mainThreadModules } from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ViewControls } from "./view-controls.tsx";

afterEach(cleanup);

it("names the toolstrip's button for framing the selection after the command it runs, Frame, as the selection panel, the HUD and the shortcut sheet do", () => {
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
      snapshot: container.get(EDITOR).snapshot(),
      compact: false,
      showcaseOn: false,
      onShowcaseCommand: () => undefined,
    }),
  );
  const button = screen.getByRole("button", { name: "Frame" });

  expect({
    action: button.getAttribute("data-action"),
    title: button.getAttribute("title"),
  }).toEqual({
    action: "focus-selection",
    title: `${commandSpec("focus").title} (F)`,
  });
});
