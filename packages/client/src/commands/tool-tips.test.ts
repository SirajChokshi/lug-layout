import { expect, it } from "vitest";
import {
  TOOL_TIP_TEXTS,
  ToolTips,
  toolTipId,
  type IToolTipStore,
  type ToolTipId,
} from "./tool-tips.ts";

const SELECTING = { mode: "select" as const, armedTable: null, drawingAisles: false };

class MemoryToolTipStore implements IToolTipStore {
  constructor(private seen: ReadonlyArray<ToolTipId> = []) {}

  load(): ReadonlyArray<ToolTipId> {
    return this.seen;
  }

  save(seen: ReadonlyArray<ToolTipId>): void {
    this.seen = [...seen];
  }
}

it("shows each tool's tip on its first use only, and remembers it after a reload", () => {
  const store = new MemoryToolTipStore();
  const tips = new ToolTips(store);
  const seen: Array<ToolTipId | null> = [];
  tips.enter("select");
  seen.push(tips.shown());
  tips.enter("track");
  seen.push(tips.shown());
  tips.enter("track");
  seen.push(tips.shown());
  tips.dismiss();
  seen.push(tips.shown());
  tips.enter("select");
  seen.push(tips.shown());
  tips.enter("track");
  seen.push(tips.shown());

  const reloaded = new ToolTips(store);
  reloaded.enter("track");
  seen.push(reloaded.shown());
  reloaded.enter("measure");
  seen.push(reloaded.shown());

  expect(seen).toEqual(["select", "track", "track", null, null, null, null, "measure"]);
});

it("gives Play its own tip, apart from the tool it was opened from", () => {
  const tips = new ToolTips(new MemoryToolTipStore());
  tips.enter(toolTipId(SELECTING, "play"));
  const play = tips.shown();
  tips.enter(toolTipId(SELECTING, "build"));

  expect({ play, build: tips.shown() }).toEqual({ play: "play", build: "select" });
});

it("tells what a drag draws while drawing tables and while drawing aisles", () => {
  const table = { ...SELECTING, mode: "table" as const };
  const tips = [table, { ...table, drawingAisles: true }].map(
    (tool) => TOOL_TIP_TEXTS[toolTipId(tool, "build")],
  );

  expect(tips).toEqual(["Drag to draw a table.", "Drag to draw an aisle."]);
});
