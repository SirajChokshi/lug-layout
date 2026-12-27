import type { IBomService, IBuilderColours, IContributorRoster, IEditor } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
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

it("says so when a builder's inventory file can't be read or their parts can't be counted, and takes the same file again", async () => {
  const kept: unknown[] = [];
  const builders = [{ id: "builder-1", name: "Ana", color: "#c91a09" }];
  const roster = {
    subscribe: () => () => {},
    contributors: () => builders,
    generation: () => 0,
    contributor: () => builders[0],
    setInventory: (id: string, inventory: unknown) => {
      kept.push([id, inventory]);
      return [];
    },
  } as unknown as IContributorRoster;
  const colours = {
    subscribe: () => () => {},
    wanted: () => false,
    show: () => {},
  } as unknown as IBuilderColours;
  const holdings = new Map([["builder-1", { models: 1, track: 0 }]]);
  const editor = {
    subscribe: () => () => {},
    builderHoldings: () => holdings,
  } as unknown as IEditor;
  const bom = {
    billOfMaterials: () => Promise.reject(new TypeError("Failed to fetch")),
  } as unknown as IBomService;
  const { container } = render(
    createElement(BuildersPanel, { roster, colours, editor, bom, readOnly: false }),
  );
  const panel = container.querySelector("details");
  if (panel === null) throw new Error("the builders panel is not drawn");
  panel.open = true;
  fireEvent(panel, new Event("toggle"));
  fireEvent.click(screen.getByRole("button", { name: "Add inventory" }));
  const input = screen.getByLabelText<HTMLInputElement>("Import inventory");
  const cleared = vi.spyOn(input, "value", "set");
  const file = new File(["Part,Color,Quantity"], "ana.csv");
  const read = vi
    .spyOn(file, "text")
    .mockRejectedValueOnce(new DOMException("moved", "NotFoundError"));

  fireEvent.change(input, { target: { files: [file] } });
  const unread = await screen.findByText(
    "ana.csv couldn't be read: check it's still on this device, then try again",
  );
  const clearedAfterFailure = cleared.mock.calls;
  read.mockRestore();
  fireEvent.change(input, { target: { files: [file] } });
  await vi.waitFor(() => expect(kept).toHaveLength(1));
  await vi.waitFor(() => expect(unread.isConnected).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Count their parts" }));

  expect(
    await screen.findByText(
      "Ana's parts couldn't be counted: check your connection, then try again",
    ),
  ).toBeTruthy();
  expect(clearedAfterFailure).toContainEqual([""]);
  expect(kept).toEqual([["builder-1", { name: "ana.csv", csv: "Part,Color,Quantity" }]]);
});
