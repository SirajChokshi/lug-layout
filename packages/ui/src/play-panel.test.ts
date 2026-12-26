import {
  EDITOR,
  mainThreadModules,
  RUNNING_GEAR,
  TRAIN_PLAY,
  type ITrainPlay,
  type PlaySnapshot,
  type PlayTrainView,
} from "@brr/client";
import { cleanup, render } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { PlayPanel } from "./play-panel.tsx";

afterEach(cleanup);

function train(index: number, label: string, named: boolean): PlayTrainView {
  return {
    index,
    slot: index + 1,
    renamable: true,
    label,
    named,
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
    route: -1,
    routes: [],
    xLdu: 0,
    zLdu: 0,
  };
}

function heldRowText(holder: PlayTrainView, targetLduPerS = 80): string {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const real = container.get(TRAIN_PLAY);
  const held: PlayTrainView = {
    ...train(0, "my-log-train.ldr", false),
    targetLduPerS,
    heldBy: holder.label,
    heldByTrain: holder.index,
  };
  const snapshot: PlaySnapshot = {
    ...real.snapshot(),
    status: "running",
    missing: null,
    error: null,
    trains: [held, holder],
    driven: 0,
  };
  const play: ITrainPlay = Object.create(real);
  play.snapshot = () => snapshot;
  const shown = render(
    createElement(PlayPanel, {
      editor: container.get(EDITOR),
      play,
      runningGear: container.get(RUNNING_GEAR),
      returnTo: "build",
      onLeave: () => {},
    }),
  );
  const text =
    shown.container.querySelector(".play-train-row .play-train-state")?.textContent ?? "";
  cleanup();
  return text;
}

it("says which train holds another by its own name when it has one, and by its number when it hasn't", () => {
  expect(heldRowText(train(1, "Ore Runner", true))).toBe("held by Ore Runner");
  expect(heldRowText(train(1, "my-container-and-tank-wagons.ldr", false))).toBe("held by train 2");
});

it("says a train that its own tail holds is held by its own cars", () => {
  expect(heldRowText(train(0, "Ore Runner", true))).toBe("held by its own cars on the track ahead");
});

it("says a train nobody asked to move is stopped, though another train stands just ahead of it", () => {
  expect(heldRowText(train(1, "Ore Runner", true), 0)).toBe("stopped");
  expect(heldRowText(train(0, "Ore Runner", true), 0)).toBe("stopped");
});
