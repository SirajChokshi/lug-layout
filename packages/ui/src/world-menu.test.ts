import { EDITOR, mainThreadModules, OUTCOMES, SHOWCASE, STARTER_WORLDS } from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { WorldMenu } from "./world-menu.tsx";

afterEach(cleanup);

const UNSTORED =
  "the plan opened, but its model files couldn't be stored on this device (this browser's storage for the site is full), so this world can't reopen with them after a reload. Export the world while this tab holds them.";

it("keeps a world's standing storage warning on the World card beside a newer result, which never replaces it", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const outcomes = container.get(OUTCOMES);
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
    createElement(WorldMenu, {
      editor,
      outcomes,
      showcase: container.get(SHOWCASE),
      starters: container.get(STARTER_WORLDS),
      picker: { pickModels: () => undefined, pickLayout: () => undefined },
      snapshot: { ...editor.snapshot(), status: "ready", storageWarnings: [UNSTORED] },
    }),
  );

  expect(screen.getByText('Exported "World 1" to World-1.brr.zip')).toBeTruthy();
  expect(screen.getByText(UNSTORED).getAttribute("data-storage")).toBe("unstored");
  expect(screen.getByRole("group", { name: "World" }).hasAttribute("open")).toBe(true);
});
