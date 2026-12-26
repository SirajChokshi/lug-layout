import {
  EDITOR,
  EDITOR_CAMERA,
  PLAN_TRACK_HEIGHTS,
  TRAIN_PLAY,
  mainThreadModules,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ViewControls } from "./view-controls.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function shown() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const camera = container.get(EDITOR_CAMERA);
  const play = container.get(TRAIN_PLAY);
  render(
    createElement(ViewControls, {
      editor: container.get(EDITOR),
      camera,
      trackHeights: container.get(PLAN_TRACK_HEIGHTS),
      play,
      snapshot: container.get(EDITOR).snapshot(),
      compact: false,
      showcaseOn: false,
      onShowcaseCommand: () => undefined,
    }),
  );
  return { camera, play };
}

function availableControls(): ReadonlyArray<string | null> {
  fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
  const actions = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '.view-controls [data-action="orbit"], .view-controls [data-action="fit-all"], .view-controls [data-action="zoom-in"], .view-controls [data-action="zoom-out"]',
    ),
  )
    .filter((button) => !button.disabled)
    .map((button) => button.getAttribute("data-action"));
  fireEvent.click(screen.getByRole("button", { name: "Zoom" }));
  return actions;
}

it("switches off what Chase and Cab would undo at once, and gives fit all and zoom back in the 2D plan", () => {
  const { camera, play } = shown();
  const snapshot = play.snapshot.bind(play);
  const running = vi
    .spyOn(play, "snapshot")
    .mockImplementation(() => ({ ...snapshot(), status: "running" }));
  const all = ["orbit", "fit-all", "zoom-in", "zoom-out", "fit-all"];
  const plan = ["fit-all", "zoom-in", "zoom-out", "fit-all"];

  for (const mode of ["chase", "cab"] as const) {
    act(() => play.setCamera(mode));
    expect(availableControls()).toEqual([]);
    expect(screen.getByRole("button", { name: "Fit all" }).getAttribute("title")).toBe(
      "The Chase and Cab cameras keep the view on the train",
    );
    act(() => camera.setMode("plan"));
    expect(availableControls()).toEqual(plan);
    act(() => camera.setMode("orbit"));
    expect(availableControls()).toEqual([]);
  }

  for (const mode of ["free", "follow"] as const) {
    act(() => play.setCamera(mode));
    expect(availableControls()).toEqual(all);
  }

  act(() => play.setCamera("chase"));
  running.mockRestore();
  act(() => play.setCamera("cab"));
  expect(availableControls()).toEqual(all);
});
