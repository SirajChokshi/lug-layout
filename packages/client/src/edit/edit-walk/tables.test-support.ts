import type { WalkFamily } from "./core.test-support.ts";

export const TABLE_WALK: WalkFamily = {
  name: "tables",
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
