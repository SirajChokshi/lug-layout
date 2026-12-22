import {
  EDITOR,
  INPUT_CONTROLLER,
  TRAIN_PLAY,
  commandEnabled,
  mainThreadModules,
  type EditorSnapshot,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { EditMenu } from "./command-menus.tsx";

afterEach(cleanup);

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
    start: container.get(EDITOR).snapshot(),
    play: container.get(TRAIN_PLAY).snapshot(),
    input: container.get(INPUT_CONTROLLER),
  };
}

it("works out Edit's rows when it opens, so Delete in the table tool follows a table the pointer came to rest on after the closed menu drew, as the Delete key does", async () => {
  const user = userEvent.setup();
  const { start, play, input } = services();
  let current: EditorSnapshot = { ...start, status: "ready", mode: "table", hoveredTable: null };
  render(createElement(EditMenu, { editor: { snapshot: () => current }, play, input }));

  current = { ...current, hoveredTable: "table-1" };
  screen.getByRole("button", { name: "Edit" }).focus();
  await user.keyboard("{Enter}");

  expect({
    offered:
      document.querySelector('[role="menuitem"][data-action="delete"]:not(:disabled)') !== null,
    deleteKey: commandEnabled("delete", current, play),
  }).toEqual({ offered: true, deleteKey: true });
});
