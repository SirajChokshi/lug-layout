import {
  EDITOR,
  EDITOR_CAMERA,
  mainThreadModules,
  TOOL_TIPS,
  TRAIN_PLAY,
  type EditorSnapshot,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ToolStatus } from "./tool-hud.tsx";

afterEach(cleanup);

it("offers Reload once the editor has stopped or couldn't start, and not while it loads or runs", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR).snapshot();
  const offered = (status: EditorSnapshot["status"]) => {
    render(
      createElement(ToolStatus, {
        snapshot: { ...editor, status, error: "WebGL2 context lost" },
        play: container.get(TRAIN_PLAY).snapshot(),
        shellMode: "build",
        toolTips: container.get(TOOL_TIPS),
        welcomeOpen: true,
        camera: container.get(EDITOR_CAMERA),
        onTryAgain: () => {},
        onToggleSeated: () => {},
      }),
    );
    const buttons = screen.queryAllByRole("button").map((button) => button.textContent);
    cleanup();
    return buttons;
  };

  expect([offered("loading"), offered("ready"), offered("stopped"), offered("error")]).toEqual([
    [],
    [],
    ["Reload"],
    ["Reload"],
  ]);
});
