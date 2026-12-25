import { EDITOR, EDITOR_CAMERA, commandSpec } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { clientContainer } from "./client-container.test-support.ts";
import { ViewControls } from "./view-controls.tsx";

afterEach(cleanup);

it("names the zoom menu's item for framing the selection after the command it runs, with its key, as the selection panel, the HUD and the shortcut sheet do", () => {
  const container = clientContainer();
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
  fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
  const item = screen.getByRole("menuitem", { name: `${commandSpec("focus").title} F` });

  expect(item.getAttribute("data-action")).toBe("focus");
});
