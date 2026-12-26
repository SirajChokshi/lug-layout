import {
  EDITOR,
  mainThreadModules,
  STARTER_WORLDS,
  type IEditor,
  type IStarterWorlds,
} from "@brr/client";
import type { WorldVersionEntry } from "@brr/schema/world";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, Fragment, type ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { useFileCommands } from "./file-menu.tsx";

afterEach(cleanup);

const PICKER = { pickModels() {}, pickLayout() {}, pickBlueBrick() {} };

function savedVersion(version: number): WorldVersionEntry {
  return { version, name: `Version ${version}`, savedAt: 0 };
}

it("shows an unnamed version under the name it will be saved with once an older version is deleted", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor: IEditor = Object.create(container.get(EDITOR), {
    versions: { value: [savedVersion(2), savedVersion(3)] },
  });
  const starters: IStarterWorlds = container.get(STARTER_WORLDS);
  function Menu(): ReactNode {
    const { run, elements } = useFileCommands(editor, editor.snapshot(), starters, PICKER);
    const open = { onClick: () => run("world-versions") };
    return createElement(Fragment, null, createElement("button", open, "Open versions"), elements);
  }

  render(createElement(Menu));
  fireEvent.click(screen.getByRole("button", { name: "Open versions" }));

  expect(screen.getByLabelText("Save this layout as").getAttribute("placeholder")).toBe(
    "Version 4",
  );
});
