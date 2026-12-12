import type { OverlapHit } from "@brr/domain";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { placementChoice } from "../connect/placement-search.ts";
import {
  TABLE_Y_PLATES,
  answersText,
  atSite,
  checkAnswers,
} from "./placement-check-parity.test-support.ts";

const RECORDED = new URL(
  "../../../test-fixtures/placement-check/typescript-check-answers.json.gz",
  import.meta.url,
);
const ACCEPTED = 0;
const OVERLAP_FROM = 9;
const OVERLAP_TO = 18;
const PARITY_TIMEOUT_MS = 600_000;

type RecordedCheck = readonly [string, unknown, unknown, ReadonlyArray<unknown>];

function verdictOf(accepted: boolean, overlap: OverlapHit): ReadonlyArray<unknown> {
  if (overlap.owner < 0) return [accepted, overlap.owner];
  return [
    accepted,
    overlap.owner,
    overlap.instance,
    overlap.bottomLdu,
    overlap.topLdu,
    overlap.cellX,
    overlap.cellZ,
    overlap.candidateInstance,
    overlap.candidateBottomLdu,
    overlap.candidateTopLdu,
  ];
}

function recordedVerdict(check: RecordedCheck): ReadonlyArray<unknown> {
  const answer = check[3];
  const overlap = answer.slice(OVERLAP_FROM, OVERLAP_TO);
  return (overlap[0] as number) < 0
    ? [answer[ACCEPTED], overlap[0]]
    : [answer[ACCEPTED], ...overlap];
}

it(
  "answers every check, search and overlap of the parity scenes (the naming test's world, real Technic pins, road plates raised and laid, and users' own files) byte for byte as the TypeScript placement check recorded, and accepts exactly the poses it accepted, naming the same blocker",
  async () => {
    const recorded = gunzipSync(await readFile(RECORDED)).toString("utf8");
    const answers = await checkAnswers((search, site) => {
      const overlap = placementChoice().overlap;
      const accepted = atSite(search, site, () =>
        search.accepts(site.body, site.pose, TABLE_Y_PLATES, overlap),
      );
      return verdictOf(accepted, overlap);
    });
    const recordedChecks = (JSON.parse(recorded) as Array<{ checks: RecordedCheck[] }>).flatMap(
      (scene) => scene.checks.map(recordedVerdict),
    );
    expect(answersText(answers)).toBe(recorded);
    expect(answers.flatMap((scene) => scene.probed)).toEqual(recordedChecks);
  },
  PARITY_TIMEOUT_MS,
);
