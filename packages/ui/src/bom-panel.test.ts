import {
  BOM_SERVICE,
  CONTRIBUTOR_ROSTER,
  EDITOR,
  mainThreadModules,
  OWNED_PARTS,
  PLAN_SERVICE,
} from "@brr/client";
import { preloadedLayoutEngine } from "@brr/client/layout-engine-testing";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { BomPanel } from "./bom-panel.tsx";

afterEach(cleanup);

const useTestEngine = await preloadedLayoutEngine();

function clientContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  return container;
}

it("groups the parts list's scope choices under one name", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  render(
    createElement(BomPanel, {
      service: container.get(BOM_SERVICE),
      ownedParts: container.get(OWNED_PARTS),
      source: container.get(EDITOR),
      roster: container.get(CONTRIBUTOR_ROSTER),
      selectionLabel: null,
      plans,
      thumbnails: null,
    }),
  );

  expect(
    within(screen.getByRole("radiogroup", { name: "Count parts in" }))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(["world", "plan"]);
});
