import {
  mainThreadModules,
  TRAIN_PLAY,
  type ITrainPlay,
  type PlaySnapshot,
  type PlaySwitchView,
  type PlayTrainView,
} from "@brr/client";
import { cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { LAYOUT_ID } from "./skip-links.tsx";
import { SwitchLevers } from "./switch-levers.tsx";
import { TrainTags } from "./train-tags.tsx";

afterEach(cleanup);

const RIGHT_BUTTON = 2;
const LEFT_BUTTON = 0;

const TRAIN: PlayTrainView = {
  index: 0,
  slot: 1,
  renamable: true,
  label: "my-log-train.ldr",
  named: false,
  vehicles: 2,
  lengthLdu: 400,
  targetLduPerS: 0,
  speedLduPerS: 0,
  direction: 1,
  derailSpeedLduPerS: 0,
  bogiesOffTrack: 0,
  blockedBy: null,
  heldBy: null,
  heldByTrain: null,
  endAhead: false,
  signal: null,
  route: -1,
  autopilot: "off",
  routes: [],
  xLdu: 0,
  zLdu: 0,
};

const SWITCH: PlaySwitchView = {
  index: 0,
  label: "Switch 1",
  leg: 0,
  branch: null,
  branches: 1,
  lock: null,
  refused: false,
  setByTrain: false,
  x: 0,
  y: 0,
  z: 0,
};

function running(): ITrainPlay {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const real = container.get(TRAIN_PLAY);
  const snapshot: PlaySnapshot = {
    ...real.snapshot(),
    status: "running",
    trains: [TRAIN],
    switches: [SWITCH],
  };
  const play: ITrainPlay = Object.create(real);
  play.snapshot = () => snapshot;
  play.projectTrains = () => {};
  play.projectSwitches = () => {};
  return play;
}

it("zooms and turns the view from a scroll or a right press on a train's tag or a switch's lever as on the table under it, and leaves a left press to the tag", () => {
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 40, height: 12 }),
  });
  Object.defineProperty(document, "fonts", { configurable: true, value: new EventTarget() });
  const play = running();
  const { container } = render(
    createElement("div", null, [
      createElement("canvas", { key: "layout", id: LAYOUT_ID }),
      createElement(TrainTags, { key: "tags", play }),
      createElement(SwitchLevers, { key: "levers", play }),
    ]),
  );
  const canvas = container.querySelector(`#${LAYOUT_ID}`);
  const reached: string[] = [];
  const reach = (event: Event): void => {
    if (event instanceof WheelEvent) reached.push(`wheel ${event.deltaY}`);
    else if (event instanceof PointerEvent) reached.push(`button ${event.button}`);
  };
  canvas?.addEventListener("wheel", reach);
  canvas?.addEventListener("pointerdown", reach);

  for (const selector of [".train-tag-hit", ".switch-lever-base"]) {
    const over = container.querySelector(selector);
    if (!over) throw new Error(`nothing drew ${selector}`);
    const scroll = createEvent.wheel(over, { deltaY: 120, cancelable: true });
    fireEvent(over, scroll);
    fireEvent.pointerDown(over, { button: RIGHT_BUTTON });
    fireEvent.pointerDown(over, { button: LEFT_BUTTON });
    reached.push(`page scrolls: ${!scroll.defaultPrevented}`);
  }

  const passed = ["wheel 120", `button ${RIGHT_BUTTON}`, "page scrolls: false"];
  expect(reached).toEqual([...passed, ...passed]);
});
