import { EDITOR, EDITOR_CAMERA, mainThreadModules, type RoadIssueView } from "@brr/client";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { RoadChecks, RoadsPanel } from "./roads-panel.tsx";

afterEach(cleanup);

const DECK_STUDS = 32;
const HALF_DECK_LDU = 320;

function openEnds(item: string, topLdu: number): ReadonlyArray<RoadIssueView> {
  return (["minZ", "maxZ"] as const).map((side) => ({
    status: "open",
    item,
    side,
    line: side === "minZ" ? -HALF_DECK_LDU : HALF_DECK_LDU,
    from: -HALF_DECK_LDU,
    to: HALF_DECK_LDU,
    topLdu,
    cells: DECK_STUDS,
    frame: {
      minX: -HALF_DECK_LDU,
      minY: topLdu,
      minZ: -HALF_DECK_LDU,
      maxX: HALF_DECK_LDU,
      maxY: topLdu + 8,
      maxZ: HALF_DECK_LDU,
    },
  }));
}

function roadsPanel(): (
  toLookAt: ReadonlyArray<RoadIssueView>,
) => ReturnType<typeof createElement> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const camera = container.get(EDITOR_CAMERA);
  const snapshot = editor.snapshot();
  return (toLookAt) =>
    createElement(RoadChecks, {
      editor,
      camera,
      snapshot: {
        ...snapshot,
        roads: { ...snapshot.roads, placements: 1, joinedCells: 1, toLookAt },
      },
    });
}

function listedEnds() {
  return within(screen.getByRole("list", { name: "Open ends", hidden: true }))
    .getAllByRole("listitem", { hidden: true })
    .map((row) => ({
      text: row.querySelector("span")?.textContent,
      button: row.querySelector("button")?.getAttribute("aria-label"),
    }));
}

it("lists only the road ends still on the table after two copies of a user's road deck stacked one above the other are deleted, telling the two ends of one piece apart by where they are", () => {
  const panel = roadsPanel();
  const ground = openEnds("my road", 0);
  const { rerender } = render(
    panel([...openEnds("my deck", -80), ...openEnds("my deck", -160), ...ground]),
  );
  const stacked = listedEnds().length;
  rerender(panel(ground));

  expect({ stacked, left: listedEnds() }).toEqual({
    stacked: 6,
    left: [
      {
        text: "Open end: my road, 32 studs, at 0, -16",
        button: "Show Open end: my road, 32 studs, at 0, -16",
      },
      {
        text: "Open end: my road, 32 studs, at 0, 16",
        button: "Show Open end: my road, 32 studs, at 0, 16",
      },
    ],
  });
});

function issue(status: RoadIssueView["status"], line: number): RoadIssueView {
  const frame = { minX: 0, minY: 0, minZ: 0, maxX: 20, maxY: 8, maxZ: 20 };
  return {
    status,
    item: "my-street",
    side: "minX",
    line,
    from: 0,
    to: 80,
    topLdu: 0,
    cells: 4,
    frame,
  };
}

function shownFor(cells: { readonly mismatchedCells: number }) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const snapshot = editor.snapshot();
  const roads = {
    ...snapshot.roads,
    placements: 1,
    openCells: 8,
    ...cells,
    toLookAt: [
      ...(cells.mismatchedCells > 0 ? [issue("mismatch", 0)] : []),
      issue("open", 1),
      issue("open", 2),
    ],
  };
  vi.spyOn(editor, "editingRoad", "get").mockReturnValue(true);
  const { container: root } = render(
    createElement(
      Fragment,
      null,
      createElement(RoadsPanel, { editor, snapshot: { ...snapshot, roads } }),
      createElement(RoadChecks, {
        editor,
        camera: container.get(EDITOR_CAMERA),
        snapshot: { ...snapshot, roads },
      }),
    ),
  );
  return {
    counts: Array.from(root.querySelectorAll(".road-key li"), (row) => row.textContent),
    listed: Array.from(root.querySelectorAll(".road-issues li"))
      .filter((row) => row.closest("details:not([open])") === null)
      .map((row) => row.getAttribute("data-status")),
    folded: root.querySelector("details:not([open]) > summary")?.textContent,
  };
}

it("stays away while road edges are only open, then lists what doesn't line up and folds the open ends behind their count", () => {
  expect({
    loose: shownFor({ mismatchedCells: 0 }),
    met: shownFor({ mismatchedCells: 4 }),
  }).toEqual({
    loose: { counts: [], listed: [], folded: undefined },
    met: {
      counts: ["Open8", "Doesn't line up4"],
      listed: ["mismatch"],
      folded: "2 open ends",
    },
  });
});
