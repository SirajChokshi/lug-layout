import { expect, it } from "vitest";
import { ToolTips, toolTipId, type TipStorage } from "./tool-tips.ts";

function memoryStorage(initial: string | null = null): TipStorage & { value: string | null } {
  const storage = {
    value: initial,
    read: () => storage.value,
    write: (value: string) => {
      storage.value = value;
    },
  };
  return storage;
}

it("shows each tool's tip on its first use only, and remembers it after a reload", () => {
  const storage = memoryStorage();
  const tips = new ToolTips(storage);
  const seen: Array<string | null> = [];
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

  const reloaded = new ToolTips(storage);
  reloaded.enter("track");
  seen.push(reloaded.shown());
  reloaded.enter("measure");
  seen.push(reloaded.shown());

  expect(seen).toEqual(["select", "track", "track", null, null, null, null, "measure"]);
});

it("gives Play its own tip and ignores a damaged record of seen tips", () => {
  const tips = new ToolTips(memoryStorage("{not json"));
  tips.enter(toolTipId("select", "play"));
  const play = tips.shown();
  tips.enter(toolTipId("select", "build"));

  expect({ play, build: tips.shown() }).toEqual({ play: "play", build: "select" });
});
