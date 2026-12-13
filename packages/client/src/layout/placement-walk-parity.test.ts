import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { WHOLE, walkAnswers, walksText } from "./placement-walk-parity.test-support.ts";

const RECORDED = new URL(
  "../../../test-fixtures/placement-walk/typescript-walk-answers.json.gz",
  import.meta.url,
);
const PARITY_TIMEOUT_MS = 600_000;

it(
  "walks every aim of the parity scenes (the naming test's world, real Technic pins, road plates, a user's sidings on laid track and users' own files, held turn, turn probe and every turn, moving and withdrawn, whole and a few pauses at a time, with a model placed between steps) byte for byte as the TypeScript walk recorded on main, aim, advance and answer alike",
  async () => {
    const recorded = gunzipSync(await readFile(RECORDED)).toString("utf8");
    const answers = await walkAnswers((search, ticket, budget) =>
      search.step(ticket, budget === WHOLE ? Number.POSITIVE_INFINITY : budget),
    );
    expect(walksText(answers)).toBe(recorded);
  },
  PARITY_TIMEOUT_MS,
);
