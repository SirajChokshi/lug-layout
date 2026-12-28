import {
  EDITOR,
  mainThreadModules,
  type EditorSnapshot,
  type GestureView,
  type HoverView,
  type IEditor,
  type RoadSnapView,
} from "@brr/client";
import { act, cleanup, render } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useChromeSnapshot, useShellSnapshot, type ShellSnapshot } from "./use-editor.ts";

afterEach(cleanup);

const HOVER: HoverView = {
  x: 20,
  z: 40,
  yPlates: 0,
  refusal: null,
  cause: null,
  waiting: null,
  onRails: false,
  couples: null,
  placement: null,
  plan: [],
  pastStage: false,
  streetFacing: null,
  turnOnR: false,
  trackRoom: null,
};

const SNAP: RoadSnapView = {
  state: "snapped",
  metCells: 2,
  joinedCells: 2,
  joinedRoadCells: 2,
  mismatchedCells: 0,
  overlappingCells: 0,
  partners: [],
};

function boxOf(models: number): GestureView {
  return { kind: "box", rule: "inside", models, pieces: 0, trains: 0 };
}

class SnapshotFeed implements Pick<IEditor, "subscribe" | "snapshot" | "versions" | "comparison"> {
  private readonly listeners = new Set<() => void>();
  readonly versions: IEditor["versions"] = [];
  readonly comparison: IEditor["comparison"] = null;

  constructor(private current: EditorSnapshot) {}

  snapshot(): EditorSnapshot {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(next: EditorSnapshot): void {
    this.current = next;
    for (const listener of this.listeners) listener();
  }
}

function startingSnapshot(): EditorSnapshot {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container.get(EDITOR).snapshot();
}

it("keeps the shell on its snapshot while only the pointer moves, and takes every other change", () => {
  const first = startingSnapshot();
  const feed = new SnapshotFeed(first);
  const shown: ShellSnapshot[] = [];
  function Shell() {
    shown.push(useShellSnapshot(feed));
    return null;
  }
  render(createElement(Shell));

  const pointed = {
    ...first,
    hover: HOVER,
    snap: SNAP,
    labels: [],
    hoverPick: "a model",
    hoveredTable: "a table",
  };
  act(() => feed.publish(pointed));
  expect(shown.length).toBe(1);
  expect(shown.at(-1)).toBe(first);

  act(() => feed.publish({ ...pointed, placements: first.placements + 1 }));
  expect(shown.at(-1)?.placements).toBe(first.placements + 1);
});

it("keeps the shell on its snapshot while a drag goes on, and takes the drag's start and end", () => {
  const first = startingSnapshot();
  const feed = new SnapshotFeed(first);
  const shown: ShellSnapshot[] = [];
  function Shell() {
    shown.push(useShellSnapshot(feed));
    return null;
  }
  render(createElement(Shell));

  const started = { ...first, gesture: boxOf(0) };
  act(() => feed.publish(started));
  expect(shown.at(-1)?.gesture?.kind).toBe("box");

  act(() => feed.publish({ ...started, gesture: boxOf(3) }));
  act(() => feed.publish({ ...started, gesture: boxOf(5) }));
  expect(shown.at(-1)).toBe(started);

  act(() => feed.publish({ ...started, gesture: null }));
  expect(shown.at(-1)?.gesture).toBeNull();
});

it("keeps the toolbar and selection panel on their snapshot while only the pointer moves, and takes a table coming under or leaving the pointer", () => {
  const first = startingSnapshot();
  const feed = new SnapshotFeed(first);
  const shown: EditorSnapshot[] = [];
  function Chrome() {
    shown.push(useChromeSnapshot(feed));
    return null;
  }
  render(createElement(Chrome));

  act(() => feed.publish({ ...first, hover: HOVER, hoverPick: "a model" }));
  act(() => feed.publish({ ...first, hover: { ...HOVER, x: 60 }, snap: SNAP }));
  expect(shown.at(-1)).toBe(first);

  const overTable = { ...first, hover: HOVER, hoveredTable: "a table" };
  act(() => feed.publish(overTable));
  expect(shown.at(-1)?.hoveredTable).toBe("a table");

  act(() => feed.publish({ ...overTable, hoveredTable: "another table" }));
  expect(shown.at(-1)).toBe(overTable);

  act(() => feed.publish({ ...overTable, hoveredTable: null }));
  expect(shown.at(-1)?.hoveredTable).toBeNull();
});

it("paces the shell's redraws while models arrive in an opening world, and shows the world's opening ending and other changes at once", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const first = startingSnapshot();
    const feed = new SnapshotFeed(first);
    const shown: ShellSnapshot[] = [];
    function Shell() {
      shown.push(useShellSnapshot(feed));
      return null;
    }
    render(createElement(Shell));
    const opening = { ...first, opening: { models: 3, imported: 0 } };
    act(() => feed.publish(opening));
    expect(shown.at(-1)).toBe(opening);

    const arrived = { ...opening, opening: { models: 3, imported: 1 }, studChecks: 1 };
    act(() => feed.publish(arrived));
    act(() => feed.publish({ ...arrived, opening: { models: 3, imported: 2 } }));
    expect(shown.at(-1)).toBe(opening);
    act(() => vi.advanceTimersByTime(250));
    expect(shown.at(-1)?.opening?.imported).toBe(2);

    const latest = feed.snapshot();
    const changed = { ...latest, mode: "place" as const };
    act(() => feed.publish(changed));
    expect(shown.at(-1)).toBe(changed);

    act(() => feed.publish({ ...changed, opening: { models: 3, imported: 3 } }));
    const opened = { ...feed.snapshot(), opening: null };
    act(() => feed.publish(opened));
    expect(shown.at(-1)).toBe(opened);
  } finally {
    vi.useRealTimers();
  }
});
