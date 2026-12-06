import {
  EDITOR,
  mainThreadModules,
  type CatalogColorView,
  type EditorSnapshot,
  type IEditor,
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

const BRUSHES: ReadonlyArray<TrackBrushChoice> = [
  choice("rebrickable-theme:236", "9V", "9V · Dark Bluish Grey", DARK_BLUISH_GREY, 7),
  choice("rebrickable-theme:236@8", "9V", "9V · Dark Grey", DARK_GREY, 6),
  choice("rebrickable-theme:66", "RC / Powered Up", "RC / Powered Up", DARK_BLUISH_GREY, 2),
];

function editor(): IEditor {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container.get(EDITOR);
}

it("names a brush's colour once in each Track system choice's tooltip, whether or not its label already names it", () => {
  const editing = editor();
  const snapshot: EditorSnapshot = {
    ...editing.snapshot(),
    status: "ready",
    readOnly: false,
    mode: "track",
    trackBrushes: BRUSHES,
  };
  render(createElement(TrackToolSection, { editor: editing, snapshot }));

  expect(screen.getAllByRole("radio").map((button) => button.getAttribute("title"))).toEqual([
    "9V · Dark Bluish Grey: 7 pieces",
    "9V · Dark Grey: 6 pieces",
    "RC / Powered Up, Dark Bluish Grey: 2 pieces",
  ]);
});
