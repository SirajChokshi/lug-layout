import type { OutcomeAction } from "./outcome-text.ts";

export const RUN_PLAY: OutcomeAction = { name: "Run Play", done: "Started Play" };
export const UNDO: OutcomeAction = { name: "Undo", done: "Undid" };
export const REDO: OutcomeAction = { name: "Redo", done: "Redid" };
