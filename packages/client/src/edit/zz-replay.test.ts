import { readFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { expect, it } from "vitest";
import { replayWalk, type WalkFamily } from "./edit-walk/core.test-support.ts";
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
const named = process.env["EDIT_WALK_FAMILIES"]?.split(",");

it("replays", async () => {
  const steps = readFileSync(process.env["REPLAY"] ?? "", "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const profiler = process.env["PROFILE"] ? new Session() : null;
  if (profiler) {
    profiler.connect();
    await profiler.post("Profiler.enable");
    await profiler.post("Profiler.setSamplingInterval", { interval: 5000 });
    await profiler.post("Profiler.start");
  }
  const result = await replayWalk(named ? ALL.filter((f) => named.includes(f.name)) : ALL, steps);
  if (profiler) writeFileSync(process.env["PROFILE"] ?? "", JSON.stringify((await profiler.post("Profiler.stop")).profile));
  writeFileSync(process.env["FAILED"] ?? "/tmp/failed.json", JSON.stringify(result.failure));
  expect(result.failure).toBeNull();
}, 3_600_000);
