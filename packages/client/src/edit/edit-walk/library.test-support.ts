import type { WalkFamily } from "./core.test-support.ts";

export const LIBRARY_WALK: WalkFamily = {
  name: "library",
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
