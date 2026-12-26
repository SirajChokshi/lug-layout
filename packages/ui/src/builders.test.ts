import type { IBomService, IBuilderColours, IContributorRoster, IEditor } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { BuildersPanel } from "./builders.tsx";

afterEach(cleanup);

it("saves a builder's new name on Enter or on leaving the field, and drops it on Escape", () => {
  const builders = [{ id: "builder-1", name: "Ana", color: "#c91a09" }];
  const saved: unknown[] = [];
  const roster = {
    subscribe: () => () => {},
    contributors: () => builders,
    update: (id: string, change: unknown) => saved.push([id, change]),
  } as unknown as IContributorRoster;
  const colours = {
    subscribe: () => () => {},
    wanted: () => false,
    show: () => {},
  } as unknown as IBuilderColours;
  const noHoldings = new Map();
  const editor = {
    subscribe: () => () => {},
    builderHoldings: () => noHoldings,
  } as unknown as IEditor;
  const bom = {} as unknown as IBomService;
  const { container } = render(
    createElement(BuildersPanel, { roster, colours, editor, bom, readOnly: false }),
  );
  const panel = container.querySelector("details");
  if (panel === null) throw new Error("the builders panel is not drawn");
  panel.open = true;
  fireEvent(panel, new Event("toggle"));
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Name of builder Ana" });
  const typed = (name: string): void => {
    field.focus();
    fireEvent.change(field, { target: { value: name } });
  };

  typed("Wrong");
  fireEvent.keyDown(field, { key: "Escape" });
  const afterEscape = { shown: field.value, saved: [...saved] };
  typed("Bea");
  fireEvent.keyDown(field, { key: "Enter" });
  typed("Cy");
  field.blur();

  expect(afterEscape).toEqual({ shown: "Ana", saved: [] });
  expect(saved).toEqual([
    ["builder-1", { name: "Bea" }],
    ["builder-1", { name: "Cy" }],
  ]);
});
