import {
  CLUB_LIBRARY,
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  type ClubItem,
  type EditorSnapshot,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ClubLibrary } from "./club-library.tsx";
import { ConfirmationsContext } from "./confirm-dialog.tsx";
import { KitLibrary } from "./kit-library.tsx";

afterEach(cleanup);

function clubItem(kind: ClubItem["kind"], path: string): ClubItem {
  return { kind, path, name: path, folder: "", sha256: path, author: null, updated: false };
}

function libraryServices() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const club = container.get(CLUB_LIBRARY);
  const view = {
    folder: "Autumn show",
    items: [clubItem("kit", "bobs-town.brr.zip"), clubItem("model", "my-signal-hut.ldr")],
    problem: null,
  };
  vi.spyOn(club, "load").mockResolvedValue();
  vi.spyOn(club, "view").mockReturnValue(view);
  return { editor: container.get(EDITOR), club, confirmations: container.get(CONFIRMATIONS) };
}

function offered(): ReadonlyArray<string> {
  return ["bobs-town.brr.zip", "my-signal-hut.ldr", "Cleo's yard"].filter(
    (name) => screen.getByText(name).closest("button")?.disabled === false,
  );
}

it("holds back the club folder's kits and the shelf's kits while a member's file is being read, but not the folder's models, and offers them again once it's in", () => {
  const { editor, club, confirmations } = libraryServices();
  const ready: EditorSnapshot = {
    ...editor.snapshot(),
    status: "ready",
    kits: [{ id: "kit-1", name: "Cleo's yard", library: "club", placements: 3, track: 0 }],
  };
  const library = (snapshot: EditorSnapshot) =>
    createElement(
      ConfirmationsContext.Provider,
      { value: confirmations },
      createElement(
        Fragment,
        null,
        createElement(ClubLibrary, { editor, club, snapshot, onOpen: () => undefined }),
        createElement(KitLibrary, { editor, snapshot }),
      ),
    );

  const { rerender } = render(library(ready));
  const before = offered();
  rerender(library({ ...ready, openingFile: { file: "adas-shed.brr.zip", model: null } }));
  const whileReading = offered();
  rerender(library(ready));

  expect({ before, whileReading, after: offered() }).toEqual({
    before: ["bobs-town.brr.zip", "my-signal-hut.ldr", "Cleo's yard"],
    whileReading: ["my-signal-hut.ldr"],
    after: ["bobs-town.brr.zip", "my-signal-hut.ldr", "Cleo's yard"],
  });
});
