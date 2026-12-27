import {
  EDITOR,
  PALETTE,
  mainThreadModules,
  type CatalogColorView,
  type EditorSnapshot,
  type TrackBrushChoice,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { TrackToolSection } from "./track-panel.tsx";

afterEach(cleanup);

const DARK_BLUISH_GREY: CatalogColorView = { code: 72, name: "Dark_Bluish_Grey", rgb: "#6C6E68" };
const DARK_GREY: CatalogColorView = { code: 8, name: "Dark_Grey", rgb: "#6D6E5C" };

function choice(
  brush: string,
  name: string,
  label: string,
  color: CatalogColorView,
  pieces: number,
): TrackBrushChoice {
  return {
    brush,
    name,
    label,
    aliases: [],
    color,
    tool: `track:${brush}`,
    pieces,
    active: false,
    thirdPartyVendor: null,
  };
}

const NINE_VOLT_DARK_GREY = "rebrickable-theme:236@8";

const BRUSHES: ReadonlyArray<TrackBrushChoice> = [
  choice("rebrickable-theme:236", "9V", "9V · Dark Bluish Grey", DARK_BLUISH_GREY, 7),
  choice(NINE_VOLT_DARK_GREY, "9V", "9V · Dark Grey", DARK_GREY, 6),
  choice("rebrickable-theme:66", "RC / Powered Up", "RC / Powered Up", DARK_BLUISH_GREY, 2),
  {
    ...choice("fxbricks", "Fx Bricks", "Fx Bricks", DARK_BLUISH_GREY, 2),
    tool: null,
    thirdPartyVendor: "Fx Bricks",
  },
];

function editor(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container;
}

function renderSection(trackBrushes: ReadonlyArray<TrackBrushChoice>): void {
  const container = editor();
  const editing = container.get(EDITOR);
  const snapshot: EditorSnapshot = {
    ...editing.snapshot(),
    status: "ready",
    readOnly: false,
    mode: "track",
    trackBrushes,
    allowThirdParty: true,
  };
  render(
    createElement(TrackToolSection, {
      editor: editing,
      snapshot,
      search: container.get(PALETTE).search,
    }),
  );
}

it("names a brush's colour once in each Track system choice's tooltip, whether or not its label already names it", () => {
  renderSection(BRUSHES);

  expect(screen.getAllByRole("radio").map((button) => button.getAttribute("title"))).toEqual([
    "9V · Dark Bluish Grey: 7 pieces",
    "9V · Dark Grey: 6 pieces",
    "RC / Powered Up, Dark Bluish Grey: 2 pieces",
    "Fx Bricks (third-party: Fx Bricks), Dark Bluish Grey: 2 pieces, no straight and curve to draw with",
  ]);
});

it("names an undrawable brush in the Not drawable note as its tooltip would, with its third-party vendor and its colour", () => {
  renderSection(BRUSHES);

  expect(screen.getByText(/^Not drawable:/u).textContent).toBe(
    "Not drawable: Fx Bricks (third-party: Fx Bricks), Dark Bluish Grey (2 pieces, no straight and curve to draw with)",
  );
});

it("glances the chosen colour variant on the Draw track heading, so a folded section tells the 9V colours apart", () => {
  renderSection(
    BRUSHES.map((brush) => ({ ...brush, active: brush.brush === NINE_VOLT_DARK_GREY })),
  );

  expect(document.querySelector(".track-tool-section .inspector-section-glance")?.textContent).toBe(
    "9V · Dark Grey",
  );
});
