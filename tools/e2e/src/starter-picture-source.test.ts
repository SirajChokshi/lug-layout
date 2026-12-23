import { decode, decodedOrThrow } from "@brr/schema/decode";
import {
  STARTER_PICTURES_FILE,
  STARTER_SHELF_FILE,
  StarterPicturesV1,
  StarterShelfV1,
  starterPicturePath,
} from "@brr/schema/starters";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STARTERS_ROOT, starterSource } from "./starter-picture-source.ts";

const WEBP_RIFF = "RIFF";
const WEBP_FORM = "WEBP";

function json(path: string): unknown {
  return JSON.parse(readFileSync(join(STARTERS_ROOT, path), "utf8"));
}

describe("starter tile pictures", () => {
  it("gives every shipped starter a WebP picture drawn from the starter as it is now", async () => {
    const shelf = decodedOrThrow(
      decode(StarterShelfV1, json(STARTER_SHELF_FILE), STARTER_SHELF_FILE),
      "the starter shelf is invalid",
    );
    const pictures = decodedOrThrow(
      decode(StarterPicturesV1, json(STARTER_PICTURES_FILE), STARTER_PICTURES_FILE),
      "the starter pictures are invalid",
    );
    const worlds = shelf.starters.map((starter) => starter.world);
    expect(Object.keys(pictures).toSorted()).toEqual(worlds.toSorted());
    for (const world of worlds) {
      const path = join(STARTERS_ROOT, starterPicturePath(world));
      expect(existsSync(path), `${world} has no tile picture`).toBe(true);
      const bytes = readFileSync(path);
      expect([bytes.toString("latin1", 0, 4), bytes.toString("latin1", 8, 12)]).toEqual([
        WEBP_RIFF,
        WEBP_FORM,
      ]);
      expect(
        pictures[world]?.source,
        `${world} changed since its tile picture was drawn; run pnpm --filter @brr/e2e starter-pictures`,
      ).toBe(await starterSource(world));
    }
  });
});
