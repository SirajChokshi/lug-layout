import type { WalkFamily } from "./core.test-support.ts";

export const TRAIN_WALK: WalkFamily = {
  name: "trains",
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
