import { expect, it } from "vitest";
import { StarterWorlds } from "./starter-worlds.ts";

type Parts = ConstructorParameters<typeof StarterWorlds>;

function startersFor(world: { readonly id: string | null }): StarterWorlds {
  const snapshot = { status: "ready", world, readOnly: false, placements: 0, track: null };
  return new StarterWorlds(
    {
      snapshot: () => snapshot,
      subscribe: () => () => undefined,
      warmModelImports: () => undefined,
    } as unknown as Parts[0],
    {} as unknown as Parts[1],
    { paths: () => [], read: () => Promise.reject(new Error("offline")), url: () => null },
    { plans: () => [] },
    { fitAll: () => undefined } as unknown as Parts[4],
  );
}

it("offers the starters for an empty first world, also for one that has no id because storage can't be used", () => {
  expect(startersFor({ id: "world-1" }).view().open).toBe(true);
  expect(startersFor({ id: null }).view().open).toBe(true);
});
