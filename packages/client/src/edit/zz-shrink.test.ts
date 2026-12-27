import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { shrunkWalk, type WalkFamily } from "./edit-walk/core.test-support.ts";
import { LAYER_WALK } from "./edit-walk/layers.test-support.ts";
import { LIBRARY_WALK } from "./edit-walk/library.test-support.ts";
import { MODEL_WALK } from "./edit-walk/models.test-support.ts";
import { NOTE_WALK } from "./edit-walk/notes.test-support.ts";
import { RUSH_WALK } from "./edit-walk/rush.test-support.ts";
import { TABLE_WALK } from "./edit-walk/tables.test-support.ts";
import { TRACK_WALK } from "./edit-walk/track.test-support.ts";
import { TRAIN_WALK } from "./edit-walk/trains.test-support.ts";
import { VERSION_WALK } from "./edit-walk/versions.test-support.ts";

const ALL: ReadonlyArray<WalkFamily> = [MODEL_WALK, TRACK_WALK, TRAIN_WALK, NOTE_WALK, TABLE_WALK, LAYER_WALK, LIBRARY_WALK, VERSION_WALK, RUSH_WALK];

it("shrinks", async () => {
  const steps = readFileSync(process.env["REPLAY"] ?? "", "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const kept = await shrunkWalk(ALL, steps, process.env["RULE"] ?? "");
  writeFileSync(process.env["KEPT"] ?? "/tmp/kept.jsonl", kept.map((step) => JSON.stringify(step)).join("\n") + "\n");
  expect(kept.length).toBeGreaterThan(0);
}, 3_600_000);
