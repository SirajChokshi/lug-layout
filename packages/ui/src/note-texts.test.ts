import {
  mainThreadModules,
  NOTE_EDIT_SESSION,
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  TEXT_ALONG_OFFSET,
  TEXT_PROJECTION_FLOATS,
  TEXT_UP_OFFSET,
  type INoteEditSession,
  type NoteTextView,
} from "@brr/client";
import { act, cleanup, render } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteTexts } from "./note-texts.tsx";

const LAYER_WIDTH_PX = 1000;
const LAYER_HEIGHT_PX = 500;
const RESTING_FRAMES = 5;
const VIEW_LDU = 1000;

let nextFrame: FrameRequestCallback | null = null;
let layerWidth = LAYER_WIDTH_PX;
let placedAt: string[] = [];

beforeEach(() => {
  layerWidth = LAYER_WIDTH_PX;
  placedAt = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    nextFrame = null;
  });
  Object.defineProperties(SVGSVGElement.prototype, {
    clientWidth: { configurable: true, get: () => layerWidth },
    clientHeight: { configurable: true, get: () => LAYER_HEIGHT_PX },
  });
  vi.spyOn(SVGTransform.prototype, "setMatrix").mockImplementation((matrix) => {
    placedAt.push(`${Math.round(matrix?.e ?? 0)},${Math.round(matrix?.f ?? 0)}`);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function text(id: string, x: number, z: number, words = id): NoteTextView {
  return {
    id,
    note: {
      kind: "text",
      index: 0,
      layer: 0,
      text: words,
      x,
      z,
      rot: 0,
      heightStuds: 4,
      color: "#000000",
    },
  };
}

interface Table {
  readonly notes: INoteEditSession;
  panX: number;
  show(views: ReadonlyArray<NoteTextView>): void;
}

function tableWith(first: ReadonlyArray<NoteTextView>): Table {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  let views = first;
  let version = 0;
  const listeners = new Set<() => void>();
  const notes: INoteEditSession = Object.create(container.get(NOTE_EDIT_SESSION));
  const table: Table = {
    notes,
    panX: 0,
    show: (next) => {
      views = next;
      version++;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
  const project = (x: number, z: number, out: Float64Array, at: number): void => {
    out[at + PROJECTED_NDC_X] = (x + table.panX) / VIEW_LDU;
    out[at + PROJECTED_NDC_Y] = -z / VIEW_LDU;
    out[at + PROJECTED_IN_VIEW] = 1;
  };
  notes.subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  notes.version = () => version;
  notes.texts = () => views;
  notes.legends = () => [];
  notes.projectLegends = () => {};
  notes.projectTexts = (out) => {
    views.forEach(({ note }, i) => {
      const at = i * TEXT_PROJECTION_FLOATS;
      const height = note.heightStuds * 20;
      project(note.x, note.z, out, at);
      project(note.x + height, note.z, out, at + TEXT_ALONG_OFFSET);
      project(note.x, note.z - height, out, at + TEXT_UP_OFFSET);
    });
  };
  render(createElement(NoteTexts, { notes }));
  return table;
}

function placedBy(frames: number): string[] {
  placedAt = [];
  for (let f = 0; f < frames; f++) nextFrame?.(0);
  return placedAt;
}

it("leaves the texts on the table alone while nothing moves, and places all of them when the camera moves or the layer changes size", () => {
  const table = tableWith([text("a", 0, 0), text("b", 200, 0), text("c", 0, 400)]);
  expect(placedAt).toEqual(["500,250", "600,250", "500,350"]);
  expect(placedBy(RESTING_FRAMES)).toEqual([]);

  table.panX = 100;
  expect(placedBy(1)).toEqual(["550,250", "650,250", "550,350"]);
  expect(placedBy(RESTING_FRAMES)).toEqual([]);

  layerWidth = LAYER_WIDTH_PX / 2;
  expect(placedBy(1)).toEqual(["275,250", "325,250", "275,350"]);
  expect(placedBy(RESTING_FRAMES)).toEqual([]);
});

it("places only the text that an edit moved, and a new text that takes the place of another", () => {
  const table = tableWith([text("a", 0, 0), text("b", 200, 0)]);

  table.show([text("a", 0, 0, "new words"), text("b", 400, 0)]);
  expect(placedBy(RESTING_FRAMES)).toEqual(["700,250"]);

  table.show([text("a", 0, 0, "new words"), text("c", 400, 0)]);
  expect(placedBy(RESTING_FRAMES)).toEqual(["700,250"]);
});
