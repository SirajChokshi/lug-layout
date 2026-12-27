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
import { afterEach, expect, it, vi } from "vitest";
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

it("counts the parts list only after the next frame has been shown", async () => {
  const container = clientContainer();
  const service = container.get(BOM_SERVICE);
  const counted = vi.spyOn(service, "billOfMaterials");
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  render(
    createElement(BomPanel, {
      service,
      ownedParts: container.get(OWNED_PARTS),
      source: container.get(EDITOR),
      selectionLabel: null,
      plans: container.get(PLAN_SERVICE),
      thumbnails: null,
      onShow: () => {},
      roster: container.get(CONTRIBUTOR_ROSTER),
    }),
  );
  const beforeFrame = counted.mock.calls.length;
  for (const frame of frames.splice(0)) frame(performance.now());
  const duringFrame = counted.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const afterFrame = counted.mock.calls.length;
  vi.restoreAllMocks();

  expect({ beforeFrame, duringFrame, afterFrame }).toEqual({
    beforeFrame: 0,
    duringFrame: 0,
    afterFrame: 1,
  });
});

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
      onShow: () => {},
    }),
  );

  expect(
    within(screen.getByRole("radiogroup", { name: "Count parts in" }))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(["world", "plan"]);
});
