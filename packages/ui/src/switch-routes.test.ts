import {
  mainThreadModules,
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
  SWITCH_ROUTES,
  type ISwitchRoutes,
  type SwitchRoutesView,
} from "@brr/client";
import { act, cleanup, render } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwitchRoutes } from "./switch-routes.tsx";

const LAYER_WIDTH_PX = 1000;
const LAYER_HEIGHT_PX = 500;
const RESTING_FRAMES = 5;
const VIEW_LDU = 1000;
const LEGS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [0, 0],
    [200, 0],
  ],
  [
    [0, 0],
    [200, 100],
  ],
];

let nextFrame: FrameRequestCallback | null = null;
let layerWidth = LAYER_WIDTH_PX;
let turns = 0;

beforeEach(() => {
  layerWidth = LAYER_WIDTH_PX;
  turns = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    nextFrame = null;
  });
  Object.defineProperties(SVGSVGElement.prototype, {
    clientWidth: { configurable: true, get: () => layerWidth },
    clientHeight: { configurable: true, get: () => LAYER_HEIGHT_PX },
  });
  const setRotate = SVGTransform.prototype.setRotate;
  vi.spyOn(SVGTransform.prototype, "setRotate").mockImplementation(function (
    this: SVGTransform,
    ...turn
  ) {
    turns++;
    setRotate.apply(this, turn);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setTo(set: number): SwitchRoutesView {
  let first = 0;
  const legs = LEGS.map((points, leg) => {
    const from = first;
    first += points.length;
    return { switchIndex: 0, leg, first: from, count: points.length, set: leg === set };
  });
  return { legs, points: first };
}

interface Table {
  panX: number;
  throwTo(leg: number): void;
}

function tableWithSwitch(): Table {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  let view = setTo(0);
  const listeners = new Set<() => void>();
  const routes: ISwitchRoutes = Object.create(container.get(SWITCH_ROUTES));
  const table: Table = {
    panX: 0,
    throwTo: (leg) => {
      view = setTo(leg);
      act(() => listeners.forEach((listener) => listener()));
    },
  };
  routes.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  routes.view = () => view;
  routes.project = (out) => {
    LEGS.flat().forEach(([x, z], p) => {
      const at = p * PROJECTION_FLOATS;
      out[at + PROJECTED_NDC_X] = (x + table.panX) / VIEW_LDU;
      out[at + PROJECTED_NDC_Y] = -z / VIEW_LDU;
      out[at + PROJECTED_IN_VIEW] = 1;
    });
  };
  render(createElement(SwitchRoutes, { routes }));
  return table;
}

function turnsIn(frames: number): number {
  turns = 0;
  for (let f = 0; f < frames; f++) nextFrame?.(0);
  return turns;
}

function shown(): string[] {
  return [...document.querySelectorAll(".switch-route")].map((leg) => {
    const line = leg.querySelector(".switch-route-line")?.getAttribute("points");
    const end = leg.querySelector(".switch-route-end")?.firstElementChild?.tagName;
    return `${line} ${end}`;
  });
}

it("leaves the switch routes alone while nothing moves, and places all of them when the camera moves or the layer changes size", () => {
  const table = tableWithSwitch();
  expect(shown()).toEqual(["500 250 600 250 path", "500 250 600 275 line"]);
  expect(turns).toBe(LEGS.length);
  expect(turnsIn(RESTING_FRAMES)).toBe(0);

  table.panX = 100;
  expect(turnsIn(1)).toBe(LEGS.length);
  expect(shown()).toEqual(["550 250 650 250 path", "550 250 650 275 line"]);
  expect(turnsIn(RESTING_FRAMES)).toBe(0);

  layerWidth = LAYER_WIDTH_PX / 2;
  expect(turnsIn(1)).toBe(LEGS.length);
  expect(shown()).toEqual(["275 250 325 250 path", "275 250 325 275 line"]);
  expect(turnsIn(RESTING_FRAMES)).toBe(0);
});

it("places the routes of a switch again when it is thrown", () => {
  const table = tableWithSwitch();
  turns = 0;

  table.throwTo(1);
  expect(turns).toBe(LEGS.length);
  expect(shown()).toEqual(["500 250 600 250 line", "500 250 600 275 path"]);
  expect(turnsIn(RESTING_FRAMES)).toBe(0);
});
