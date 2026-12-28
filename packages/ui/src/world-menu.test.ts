import {
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  NOTICES,
  OUTCOMES,
  SHOWCASE,
  type EditorSnapshot,
  type SaveState,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmationsContext, ConfirmHost } from "./confirm-dialog.tsx";
import { WorldMenu } from "./world-menu.tsx";
import { WorldTitle } from "./world-title.tsx";

afterEach(cleanup);

const UNSTORED =
  "the plan opened, but its model files couldn't be stored on this device (this browser's storage for the site is full), so this world can't reopen with them after a reload. Export the world while this tab holds them.";

function worldMenuServices() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return {
    editor: container.get(EDITOR),
    outcomes: container.get(OUTCOMES),
    confirmations: container.get(CONFIRMATIONS),
    notices: container.get(NOTICES),
  };
}

function worldMenu(services: ReturnType<typeof worldMenuServices>, snapshot: EditorSnapshot) {
  const { confirmations, editor, outcomes } = services;
  return createElement(
    ConfirmationsContext.Provider,
    { value: confirmations },
    createElement(WorldMenu, { editor, outcomes, snapshot }),
    createElement(ConfirmHost),
  );
}

it("keeps a world's standing storage warning on the World card beside a newer result, which never replaces it", () => {
  const services = worldMenuServices();
  const { editor, outcomes } = services;
  outcomes.report(
    { name: "Export the world", done: "Exported", object: '"World 1" to World-1.brr.zip' },
    {
      status: "applied",
      changes: [{ kind: "added", subject: { kind: "lug:file", id: "World-1.brr.zip" } }],
      reasons: [],
    },
    "document",
  );

  render(
    worldMenu(services, { ...editor.snapshot(), status: "ready", storageWarnings: [UNSTORED] }),
  );

  expect(screen.getByText('Exported "World 1" to World-1.brr.zip')).toBeTruthy();
  expect(screen.getByText(UNSTORED).getAttribute("data-storage")).toBe("unstored");
  expect(screen.getByRole("group", { name: "World" }).hasAttribute("open")).toBe(true);
});

it("keeps the World card folded while a world opens and after it opens, and keeps it open through a later open when the builder opened it", () => {
  const services = worldMenuServices();
  services.outcomes.report(
    { name: "Open the world", done: "Opened", object: "club-loop.brr.zip" },
    { status: "applied", changes: [], reasons: [] },
    "document",
  );
  const ready: EditorSnapshot = { ...services.editor.snapshot(), status: "ready" };
  const opening: EditorSnapshot = {
    ...ready,
    openingFile: { file: "club-loop.brr.zip", model: null },
  };
  const menu = (snapshot: EditorSnapshot) => worldMenu(services, snapshot);

  const { rerender } = render(menu(opening));
  const card = screen.getByRole("group", { name: "World" });
  const whileOpening = card.hasAttribute("open");
  fireEvent(card, new Event("toggle"));
  rerender(menu(ready));
  const afterOpening = card.hasAttribute("open");
  card.setAttribute("open", "");
  fireEvent(card, new Event("toggle"));
  rerender(menu(ready));
  rerender(menu(opening));
  rerender(menu(ready));
  const openedByBuilder = card.hasAttribute("open");

  expect({ whileOpening, afterOpening, openedByBuilder }).toEqual({
    whileOpening: false,
    afterOpening: false,
    openedByBuilder: true,
  });
});

it("keeps offering to try an unfinished import again after a newer file result takes its place on the World card", () => {
  const services = worldMenuServices();
  const { editor, outcomes } = services;
  const imported = outcomes.report(
    { name: "Import a model", done: "Imported", object: "my-depot.ldr" },
    { status: "refused", changes: [], reasons: [] },
    "document",
  );
  outcomes.report(
    { name: "Export the world", done: "Exported", object: '"World 1" to World-1.brr.zip' },
    { status: "applied", changes: [], reasons: [] },
    "document",
  );

  render(
    worldMenu(services, {
      ...editor.snapshot(),
      status: "ready",
      importRetry: ["my-depot.ldr"],
      modelImport: {
        file: "my-depot.ldr",
        status: "refused",
        item: null,
        reason: "the part library didn't answer",
        report: null,
        studio: null,
        offLattice: [],
        restTie: null,
        outcome: imported,
      },
    }),
  );

  expect(screen.getByText(/^my-depot\.ldr didn't finish importing/u)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  expect(screen.getByRole("group", { name: "World" }).hasAttribute("open")).toBe(false);
});

it("keeps a file's result on the World card however much the builder edits after it", () => {
  const services = worldMenuServices();
  const { editor, outcomes } = services;
  outcomes.report(
    { name: "Import a model", done: "Imported", object: "my-depot.ldr" },
    { status: "applied", changes: [], reasons: [] },
    "document",
  );
  const snapshot: EditorSnapshot = { ...editor.snapshot(), status: "ready" };
  render(worldMenu(services, snapshot));
  act(() => {
    for (let edit = 0; edit < 100; edit++) {
      outcomes.report(
        { name: "Move", done: "Moved" },
        { status: "applied", changes: [], reasons: [] },
      );
    }
  });

  expect(screen.queryByText("Imported my-depot.ldr")).not.toBeNull();
});

it("shows no save badge and no Retry beside a world that was deleted, and both beside one whose save failed", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const showcase = container.get(SHOWCASE);
  const shown = (save: SaveState) => {
    const snapshot: EditorSnapshot = {
      ...editor.snapshot(),
      status: "ready",
      opening: null,
      world: {
        id: "world-1",
        name: "World 1",
        placements: 3,
        track: 0,
        shards: 1,
        save,
        pinnedBundleVersion: "test",
        newerStations: false,
        openMs: 0,
      },
    };
    const { container: root, unmount } = render(
      createElement(
        ConfirmationsContext.Provider,
        { value: container.get(CONFIRMATIONS) },
        createElement(WorldTitle, { editor, snapshot, showcase, narrow: false }),
      ),
    );
    const seen = {
      badge: root.querySelector(".world-save")?.textContent ?? null,
      retry: root.querySelector(".world-retry") !== null,
    };
    unmount();
    return seen;
  };

  expect({ failed: shown("failed"), deleted: shown("deleted") }).toEqual({
    failed: { badge: "Not saved", retry: true },
    deleted: { badge: null, retry: false },
  });
});

it("opens the World card by itself for a deleted world and shows that it was deleted, without Not saved or Discard", () => {
  const services = worldMenuServices();
  const { editor, outcomes } = services;
  const deleted =
    "World 1 was deleted in another tab, so this tab doesn't save it again. Open another world, or export a .brr.zip to keep what's here.";
  outcomes.report(
    { name: "Save", done: "Saved" },
    {
      status: "refused",
      changes: [],
      reasons: [{ code: "lug:failed", subjects: [], detail: deleted }],
    },
    "document",
  );
  const snapshot: EditorSnapshot = {
    ...editor.snapshot(),
    status: "ready",
    opening: null,
    world: {
      id: "world-1",
      name: "World 1",
      placements: 3,
      track: 0,
      shards: 1,
      save: "deleted",
      pinnedBundleVersion: "test",
      newerStations: false,
      openMs: 0,
    },
  };

  render(worldMenu(services, snapshot));
  const card = screen.getByRole("group", { name: "World" });

  expect({
    open: card.hasAttribute("open"),
    message: card.querySelector(".world-outcome")?.textContent?.includes(deleted),
    notSaved: screen.queryByText("Not saved") !== null,
    discard: screen.queryByRole("button", { name: "Discard unsaved edits" }) !== null,
  }).toEqual({ open: true, message: true, notSaved: false, discard: false });
});

it.each(["the World card", "the notice"] as const)(
  "asks before Try again on %s opens a world file over a world this browser can't store",
  async (place) => {
    const services = worldMenuServices();
    const { editor, outcomes, notices } = services;
    const retry = vi.spyOn(editor, "retryWorldImport").mockResolvedValue(true);
    const base = editor.snapshot();
    const serial = (outcomes.latest()?.serial ?? 0) + 1;
    const snapshot: EditorSnapshot = {
      ...base,
      status: "ready",
      opening: null,
      storageError: "storage is off",
      unsavedEdits: true,
      worldRetry: { file: "club-loop.brr.zip", outcome: serial },
      world: {
        id: null,
        name: "World 1",
        placements: 3,
        track: 0,
        shards: 1,
        save: "off",
        pinnedBundleVersion: "test",
        newerStations: false,
        openMs: 0,
      },
    };
    vi.spyOn(editor, "snapshot").mockReturnValue(snapshot);
    outcomes.report(
      { name: "Import club-loop.brr.zip", done: "Opened" },
      {
        status: "refused",
        changes: [],
        reasons: [{ code: "lug:failed", subjects: [], detail: "the part library didn't answer" }],
      },
      "document",
    );
    render(worldMenu(services, snapshot));

    if (place === "the notice") {
      act(() =>
        notices
          .notices()
          .find(({ action }) => action?.label === "Try again")
          ?.action?.run(0),
      );
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    }

    const asked = screen.queryByRole("alertdialog", { name: 'Replace unsaved "World 1"?' });
    expect({ asked: asked !== null, retriedUnasked: retry.mock.calls.length }).toEqual({
      asked: true,
      retriedUnasked: 0,
    });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
  },
);
