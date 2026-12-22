import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { BUNDLE_DATA_FILES, FIXTURES_DIRECTORY } from "./bundle-data.ts";
import { renderCommittedFixtureAttribution } from "./committed-fixture-attribution.ts";
import type { InputLock } from "./fetch-ldraw.ts";
import { readThirdPartyTrack } from "./third-party/third-party-sources.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const FIRST_COMMITTED_FIXTURE_SECTION = "## Test data\n";

it("regenerating the attribution writes back every section the committed file has from committed fixtures, the hand-edited worlds among them", async () => {
  const attribution = await readFile(join(repoRoot, FIXTURES_DIRECTORY, "ATTRIBUTION.md"), "utf8");
  const lock = JSON.parse(
    await readFile(join(repoRoot, BUNDLE_DATA_FILES.lock), "utf8"),
  ) as InputLock;
  if (lock.connectivity === undefined) throw new Error("ldraw.lock.json pins no connectivity");

  const thirdParty = await readThirdPartyTrack(join(repoRoot, BUNDLE_DATA_FILES.thirdPartyTrack));

  const regenerated = (
    await renderCommittedFixtureAttribution(repoRoot, lock.connectivity, thirdParty)
  ).join("\n");

  expect(regenerated).toContain("## Hand-edited worlds\n");
  expect(regenerated).toBe(attribution.slice(attribution.indexOf(FIRST_COMMITTED_FIXTURE_SECTION)));
});
