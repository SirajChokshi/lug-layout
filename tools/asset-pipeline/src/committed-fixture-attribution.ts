import { join } from "node:path";
import { renderBlueBrickAttribution } from "./bluebrick-attribution.ts";
import { renderClosureParityAttribution } from "./closure-parity-attribution.ts";
import { renderCompilerWireAttribution } from "./compiler-wire-attribution.ts";
import { renderExcuseCasesAttribution } from "./excuse-cases-attribution.ts";
import { renderTestDataAttribution, type ConnectivityLock } from "./fetch-ldraw.ts";
import { renderHandEditedWorldsAttribution } from "./hand-edited-worlds-attribution.ts";
import { renderPlacementCheckAttribution } from "./placement-check-attribution.ts";
import { renderPlacementWalkAttribution } from "./placement-walk-attribution.ts";
import { renderRoadParityAttribution } from "./road-parity-attribution.ts";
import { renderSolidContactAttribution } from "./solid-contact-attribution.ts";
import { renderTrackParityAttribution } from "./track-parity-attribution.ts";
import type { ThirdPartyTrackFile } from "./third-party/third-party-sources.ts";

export const MILS_FIXTURES = join("packages", "test-fixtures", "mils");
export const USER_FILES = join("packages", "test-fixtures", "user-files");
const TEST_DATA_DIRECTORIES = [
  join("packages", "import", "test-data"),
  join("packages", "test-fixtures", "ldconfig"),
  MILS_FIXTURES,
  USER_FILES,
  join("packages", "test-fixtures", "user-models"),
];

export async function renderCommittedFixtureAttribution(
  repoRoot: string,
  connectivity: ConnectivityLock,
  thirdParty: ThirdPartyTrackFile,
): Promise<ReadonlyArray<string>> {
  return [
    await renderTestDataAttribution(repoRoot, TEST_DATA_DIRECTORIES),
    await renderHandEditedWorldsAttribution(repoRoot),
    await renderCompilerWireAttribution(repoRoot, connectivity, thirdParty),
    await renderExcuseCasesAttribution(repoRoot, connectivity),
    await renderRoadParityAttribution(repoRoot),
    await renderPlacementCheckAttribution(repoRoot),
    await renderTrackParityAttribution(repoRoot),
    await renderClosureParityAttribution(repoRoot),
    await renderPlacementWalkAttribution(repoRoot),
    await renderSolidContactAttribution(repoRoot),
    await renderBlueBrickAttribution(repoRoot),
  ];
}
