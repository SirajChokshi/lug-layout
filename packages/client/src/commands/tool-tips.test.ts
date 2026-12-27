import { expect, it } from "vitest";
import { ToolTips, toolTipId, type IToolTipStore, type ToolTipId } from "./tool-tips.ts";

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
  tips.enter(toolTipId({ mode: "select", armedTable: null }, "play"));
  const play = tips.shown();
  tips.enter(toolTipId({ mode: "select", armedTable: null }, "build"));

  expect({ play, build: tips.shown() }).toEqual({ play: "play", build: "select" });
});
