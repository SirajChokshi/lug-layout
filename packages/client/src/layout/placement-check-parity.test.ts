import { placementChoice, type OverlapHit } from "@brr/domain";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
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
const FLUSHED_SEARCHES = 2;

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

interface SearchWindow {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly radiusLdu: number;
  readonly firstTurn: number;
}

type RecordedSearch = readonly [string, SearchWindow, number, ReadonlyArray<unknown>];

const X = 1;
const Z = 2;
const Y_PLATES = 3;
const VOTES = 5;
const FOOTING = 7;
const FLUSH_WORDS = new Set([X, Z, FOOTING, FOOTING + 1]);

function flushedBeside(
  window: SearchWindow,
  now: ReadonlyArray<unknown>,
  was: ReadonlyArray<unknown>,
): boolean {
  const x = Number(now[X]);
  const z = Number(now[Z]);
  return (
    window.radiusLdu > 0 &&
    window.firstTurn === 0 &&
    was[X] === window.x &&
    was[Z] === window.z &&
    was[ACCEPTED] === true &&
    was[VOTES] === 0 &&
    was[FOOTING] === "table" &&
    now[ACCEPTED] === true &&
    now[VOTES] === 0 &&
    now[FOOTING] === "table" &&
    now[Y_PLATES] === window.yPlates &&
    (x - window.x) ** 2 + (z - window.z) ** 2 <= window.radiusLdu ** 2 &&
    now.every((word, k) => FLUSH_WORDS.has(k) || word === was[k])
  );
}

it(
  "answers every check, search and overlap of the parity scenes (the naming test's world, real Technic pins, road plates raised and laid, and users' own files) as the TypeScript placement check recorded, and accepts exactly the poses it accepted, naming the same blocker, except that an unmated model left on the table at the cursor may settle flush beside a neighbour within reach",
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
    const recordedSearches = (JSON.parse(recorded) as Array<{ searches: RecordedSearch[] }>).map(
      (scene) => scene.searches,
    );
    let flushed = 0;
    const unflush: string[] = [];
    const matched = answers.map((scene, s) => ({
      ...scene,
      searches: scene.searches.map((search, k) => {
        const was = recordedSearches[s]?.[k];
        const now = search as unknown as RecordedSearch;
        if (!was || JSON.stringify(now[3]) === JSON.stringify(was[3])) return search;
        if (!flushedBeside(now[1], now[3], was[3])) return search;
        flushed++;
        if (scene.flush[k] !== true) unflush.push(`scene ${s} search ${k}`);
        return [now[0], now[1], now[2], was[3]] as unknown as typeof search;
      }),
    }));
    expect(answersText(matched)).toBe(recorded);
    expect(unflush).toEqual([]);
    expect(flushed).toBe(FLUSHED_SEARCHES);
    expect(answers.flatMap((scene) => scene.probed)).toEqual(recordedChecks);
  },
  PARITY_TIMEOUT_MS,
);

interface InTheWay {
  readonly oneAtATime: ReadonlyArray<unknown>;
  readonly atOnce: ReadonlyArray<unknown>;
  readonly standsWithoutThem: boolean;
  readonly saidToStand: boolean;
}

it(
  "finds every placement in a held body's way at once, in the order and with the overlaps that taking them away one at a time finds",
  async () => {
    const overlap = placementChoice().overlap;
    const answers = await checkAnswers((search, site): InTheWay => {
      const accepts = () => search.accepts(site.body, site.pose, TABLE_Y_PLATES, overlap);
      const gone = new Set(site.withheld);
      const oneAtATime: unknown[] = [];
      let accepted = atSite(search, site, accepts);
      while (!accepted && overlap.owner >= 0) {
        oneAtATime.push(verdictOf(false, overlap));
        gone.add(overlap.owner);
        accepted = search.withdrawn(gone, accepts);
      }
      return atSite(search, site, () => {
        const found = search.blockers(site.body, site.pose, TABLE_Y_PLATES);
        const atOnce = Array.from({ length: found.count }, (_, k) => {
          found.hitAt(k, overlap);
          return verdictOf(false, overlap);
        });
        return {
          oneAtATime,
          atOnce,
          standsWithoutThem: accepted,
          saidToStand: found.standsWithout,
        };
      });
    });
    const sites = answers.flatMap(({ probed }) => probed as InTheWay[]);
    expect(sites.map(({ atOnce }) => atOnce)).toEqual(sites.map(({ oneAtATime }) => oneAtATime));
    expect(sites.filter((site) => site.saidToStand && !site.standsWithoutThem)).toEqual([]);
    expect(sites.filter(({ atOnce }) => atOnce.length > 1).length).toBeGreaterThan(0);
  },
  PARITY_TIMEOUT_MS,
);
