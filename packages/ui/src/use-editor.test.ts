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
import { afterEach, expect, it } from "vitest";
import { useShellSnapshot, type ShellSnapshot } from "./use-editor.ts";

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

class SnapshotFeed implements Pick<IEditor, "subscribe" | "snapshot"> {
  private readonly listeners = new Set<() => void>();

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

function heldGroup(dx: number, refusal: string | null): GestureView {
  return {
    kind: "move",
    models: 4,
    pieces: 0,
    trains: 0,
    dx,
    dz: 0,
    refusal,
    cause: null,
    opensJoins: 0,
    trackJoins: 0,
    placement: null,
    leaves: [],
    plan: [],
  };
}

it("keeps the shell on its snapshot while a held group is dragged, and takes the drag's start and end", () => {
  const first = startingSnapshot();
  const feed = new SnapshotFeed(first);
  const shown: ShellSnapshot[] = [];
  function Shell() {
    shown.push(useShellSnapshot(feed));
    return null;
  }
  render(createElement(Shell));

  const started = { ...first, gesture: heldGroup(0, null) };
  act(() => feed.publish(started));
  expect(shown.at(-1)).toBe(started);
  const renders = shown.length;

  act(() => feed.publish({ ...started, gesture: heldGroup(20, null) }));
  act(() => feed.publish({ ...started, gesture: heldGroup(40, "Blocked") }));
  expect(shown.length).toBe(renders);
  expect(shown.at(-1)).toBe(started);

  const ended = { ...started, gesture: null };
  act(() => feed.publish(ended));
  expect(shown.at(-1)).toBe(ended);
});
