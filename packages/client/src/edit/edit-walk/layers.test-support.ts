import type { WalkFamily } from "./core.test-support.ts";

export const LAYER_WALK: WalkFamily = {
  name: "layers",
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
