import type { OutcomeAction } from "./outcome-text.ts";

export const RUN_PLAY: OutcomeAction = { name: "Run Play", done: "Started Play" };
export const UNDO: OutcomeAction = { name: "Undo", done: "Undid" };
export const REDO: OutcomeAction = { name: "Redo", done: "Redid" };
export const PLACE_MORE: OutcomeAction = {
  name: "Place more like the selection",
  done: "Placed more like the selection",
};
