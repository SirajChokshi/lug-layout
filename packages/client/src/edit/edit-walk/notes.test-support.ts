import type { WalkFamily } from "./core.test-support.ts";

export const NOTE_WALK: WalkFamily = {
  name: "notes",
  weight: 0,
  async prepare() {},
  next() {
    return null;
  },
  async apply() {
    return false;
  },
  live() {
    return null;
  },
};
