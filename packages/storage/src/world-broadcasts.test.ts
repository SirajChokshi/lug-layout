import { afterEach, expect, it, vi } from "vitest";
import { BroadcastWorldDeletions } from "./world-deletions.ts";
import { BroadcastWorldSaves } from "./world-saves.ts";

class CountedChannel extends BroadcastChannel {
  static open = 0;
  private counted = true;

  constructor(name: string) {
    super(name);
    CountedChannel.open += 1;
  }

  override close(): void {
    if (this.counted) CountedChannel.open -= 1;
    this.counted = false;
    super.close();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("still tells another tab of a save announced after the sender closes, and leaves no channel open", async () => {
  vi.stubGlobal("BroadcastChannel", CountedChannel);
  const otherTab = new BroadcastWorldSaves();
  const heard = new Promise<void>((resolve) => {
    const stop = otherTab.listen("world-1", () => {
      stop();
      resolve();
    });
  });
  const saves = new BroadcastWorldSaves();
  saves.close();
  const open = CountedChannel.open;

  saves.announce("world-1");

  expect(CountedChannel.open).toBe(open);
  await heard;
});

it("still tells another tab of a deletion announced after the sender closes, and leaves no channel open", async () => {
  vi.stubGlobal("BroadcastChannel", CountedChannel);
  const otherTab = new BroadcastWorldDeletions();
  const heard = new Promise<string>((resolve) => {
    const stop = otherTab.listen((id) => {
      stop();
      resolve(id);
    });
  });
  const deletions = new BroadcastWorldDeletions();
  deletions.close();
  const open = CountedChannel.open;

  deletions.announce("world-2");

  expect(CountedChannel.open).toBe(open);
  expect(await heard).toBe("world-2");
});

it("sends no editing hand-over notice once the sender closes, and opens no channel for it", async () => {
  vi.stubGlobal("BroadcastChannel", CountedChannel);
  const heard: string[] = [];
  const stop = new BroadcastWorldSaves().hear("world-1", (notice, tab) => {
    heard.push(`${notice} from ${tab}`);
  });
  const closedTab = new BroadcastWorldSaves();
  closedTab.close();
  const open = CountedChannel.open;

  closedTab.tell("world-1", "edit-wanted", "closed-tab");

  expect(CountedChannel.open).toBe(open);
  const liveTab = new BroadcastWorldSaves();
  liveTab.tell("world-1", "edit-ready", "live-tab");
  await vi.waitFor(() => expect(heard).toContain("edit-ready from live-tab"));
  stop();
  liveTab.close();
  expect(heard).toEqual(["edit-ready from live-tab"]);
});

it("tells and hears nothing, without failing, in a browser that blocks the site's data and refuses the channel", () => {
  vi.stubGlobal("BroadcastChannel", function RefusedChannel() {
    throw new DOMException("The operation is insecure.", "SecurityError");
  });
  const deletions = new BroadcastWorldDeletions();
  const saves = new BroadcastWorldSaves();
  const heard: string[] = [];

  const stops = [
    deletions.listen((id) => heard.push(id)),
    saves.listen("world-1", () => heard.push("saved")),
    saves.hear("world-1", (notice) => heard.push(notice)),
  ];
  deletions.announce("world-1");
  saves.announce("world-1");
  saves.tell("world-1", "edit-wanted", "tab-1");
  for (const stop of stops) stop();

  expect(heard).toEqual([]);
});
