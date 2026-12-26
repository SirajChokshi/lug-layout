import { DISPLAY_SKIRT_NAVY_SRGB, EDITOR, mainThreadModules } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { DisplaySection } from "./display-section.tsx";

afterEach(cleanup);

it("lets a builder choose the display table's skirt colour and hide or show the table", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const section = () =>
    createElement(DisplaySection, { editor, display: editor.snapshot().display });
  const view = render(section());
  const refresh = () => view.rerender(section());

  fireEvent.click(screen.getByRole("button", { name: "Navy skirt" }));
  refresh();
  const navy = editor.snapshot().display;
  const pressed = screen.getByRole("button", { name: "Navy skirt" }).getAttribute("aria-pressed");
  fireEvent.change(screen.getByLabelText("Custom skirt colour"), { target: { value: "#123456" } });
  refresh();
  const custom = editor.snapshot().display;
  fireEvent.click(screen.getByLabelText("Show display table"));
  refresh();
  const hidden = editor.snapshot().display;
  const red = screen.getByRole("button", { name: "Red skirt" });
  const swatchDisabled = red instanceof HTMLButtonElement && red.disabled;
  fireEvent.click(screen.getByLabelText("Show display table"));
  refresh();
  fireEvent.click(screen.getByRole("button", { name: "Slate skirt" }));

  expect({ navy, pressed, custom, hidden, swatchDisabled }).toEqual({
    navy: { showStage: true, skirtSrgb: DISPLAY_SKIRT_NAVY_SRGB },
    pressed: "true",
    custom: { showStage: true, skirtSrgb: 0x123456 },
    hidden: { showStage: false, skirtSrgb: 0x123456 },
    swatchDisabled: true,
  });
  expect(editor.snapshot().display).toEqual({ showStage: true, skirtSrgb: null });
});
