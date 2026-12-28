import {
  EDITOR,
  mainThreadModules,
  RUNNING_GEAR,
  TRAIN_PLAY,
  type ITrainPlay,
  type PlayAutopilot,
  type PlaySnapshot,
  type PlayTrainView,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { PlayConsole, PlayPanel } from "./play-panel.tsx";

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
    signal: null,
    route: -1,
    autopilot: "off",
    routes: [],
    xLdu: 0,
    zLdu: 0,
  };
}

function heldRowText(
  holder: PlayTrainView,
  targetLduPerS = 80,
  autopilot: PlayAutopilot = "off",
): string {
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
    autopilot,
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

it("announces why a locked switch won't throw, each time it is tried, in a status that was in the console before the first try", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const real = container.get(TRAIN_PLAY);
  const consoleSaying = (notice: string | null, refusedThrows: number) => {
    const snapshot: PlaySnapshot = {
      ...real.snapshot(),
      status: "running",
      trains: [train(0, "my-log-train.ldr", false)],
      notice,
      refusedThrows,
    };
    const play: ITrainPlay = Object.create(real);
    play.snapshot = () => snapshot;
    return createElement(PlayConsole, { play });
  };
  const locked =
    "Switch 1 is locked: my-log-train is on it. Drive my-log-train off this switch to unlock it.";
  const { rerender } = render(consoleSaying(null, 0));
  const status = screen.getByRole("status");
  const additions = new MutationObserver(() => {});
  additions.observe(status, { childList: true, subtree: true, characterData: true });
  const heard = () =>
    additions
      .takeRecords()
      .flatMap(({ addedNodes }) => [...addedNodes].map(({ textContent }) => textContent));

  const atFirst = status.textContent;
  rerender(consoleSaying(locked, 1));
  const firstTry = heard();
  rerender(consoleSaying(locked, 1));
  const whileItStays = heard();
  rerender(consoleSaying(locked, 2));

  expect({ atFirst, firstTry, whileItStays, secondTry: heard() }).toEqual({
    atFirst: "",
    firstTry: [locked],
    whileItStays: [],
    secondTry: [locked],
  });
});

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

it("says an autopiloted train is held by the train ahead, or waits at its station", () => {
  const ahead = train(1, "Ore Runner", true);
  expect(heldRowText(ahead, 0, "running")).toBe("held by Ore Runner");
  expect(heldRowText(ahead, 0, "dwelling")).toBe("stopped at the station");
});

it("keeps Stop and the throttle focusable at their limits, speaks the throttle in the speedometer's units and never announces the changing speed", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const real = container.get(TRAIN_PLAY);
  const at = (targetLduPerS: number, speedLduPerS: number, autopilot: PlayAutopilot = "off") => {
    const snapshot: PlaySnapshot = {
      ...real.snapshot(),
      status: "running",
      trains: [{ ...train(0, "my-log-train.ldr", false), speedLduPerS }],
      driven: 0,
      maxSpeedLduPerS: 400,
      targetLduPerS,
      speedLduPerS,
      autopilot,
      direction: 1,
    };
    const play: ITrainPlay = Object.create(real);
    play.snapshot = () => snapshot;
    const { container: shown } = render(createElement(PlayConsole, { play }));
    const offButStaying = screen
      .getAllByRole<HTMLButtonElement>("button")
      .filter((button) => button.getAttribute("aria-disabled") === "true" && !button.disabled)
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
    const spoken = [...shown.querySelectorAll("[aria-live]")].map((region) => region.textContent);
    const throttle = screen.getByRole("slider").getAttribute("aria-valuetext");
    cleanup();
    return { offButStaying, spoken, throttle };
  };

  expect({
    stopped: at(0, 0),
    flatOut: at(400, 212),
    selfDriving: at(0, 150, "running"),
  }).toEqual({
    stopped: { offButStaying: ["Stop (Space)"], spoken: ["stopped"], throttle: "stopped" },
    flatOut: {
      offButStaying: ["Throttle forward"],
      spoken: ["forward"],
      throttle: "20.0 studs/s forward",
    },
    selfDriving: { offButStaying: [], spoken: ["forward"], throttle: "stopped" },
  });
});

it("can be left while the trains are being set on the rails, and once they can't run offers Play again beside the way back", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const real = container.get(TRAIN_PLAY);
  const pressed: string[] = [];
  const press = (shown: Partial<PlaySnapshot>) => {
    const snapshot = { ...real.snapshot(), ...shown };
    const play: ITrainPlay = Object.create(real);
    play.snapshot = () => snapshot;
    play.start = async () => {
      pressed.push("started");
    };
    render(
      createElement(PlayPanel, {
        editor: container.get(EDITOR),
        play,
        runningGear: container.get(RUNNING_GEAR),
        returnTo: "build",
        onLeave: () => pressed.push("left"),
      }),
    );
    for (const button of screen.getAllByRole("button")) button.click();
    cleanup();
    return pressed.splice(0);
  };

  expect({
    loading: press({ status: "loading" }),
    failed: press({ status: "error", error: "the train engine stopped working" }),
  }).toEqual({ loading: ["left"], failed: ["started", "left"] });
});
