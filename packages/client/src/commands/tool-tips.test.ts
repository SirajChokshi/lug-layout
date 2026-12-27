import { expect, it } from "vitest";
import {
  TOOL_TIP_TEXTS,
  ToolTips,
  toolTipId,
  type IToolTipStore,
  type TippedTool,
  type ToolTipId,
} from "./tool-tips.ts";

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

const CLUB_TRESTLE = {
  typeId: 1,
  turn: 0,
  name: "Club trestle",
  widthMm: 1280,
  depthMm: 640,
} as const;
const SELECTING: TippedTool = { mode: "select", armedTable: null, drawingAisles: false };

it("gives Play its own tip, apart from the tool it was opened from", () => {
  const tips = new ToolTips(new MemoryToolTipStore());
  tips.enter(toolTipId(SELECTING, "play"));
  const play = tips.shown();
  tips.enter(toolTipId(SELECTING, "build"));

  expect({ play, build: tips.shown() }).toEqual({ play: "play", build: "select" });
});

it("tells what a drag or a click draws while drawing tables, setting down a table type and drawing aisles", () => {
  const table: TippedTool = { ...SELECTING, mode: "table" };
  const tips = [
    table,
    { ...table, armedTable: CLUB_TRESTLE },
    { ...table, drawingAisles: true },
  ].map((tool) => TOOL_TIP_TEXTS[toolTipId(tool, "build")]);

  expect(tips).toEqual([
    "Drag to draw a table.",
    "Click to set a table down.",
    "Drag to draw an aisle.",
  ]);
});
