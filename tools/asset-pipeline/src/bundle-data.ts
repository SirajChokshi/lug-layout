import { PART_ROLES_FILE } from "./catalog/part-roles.ts";
import { LEVEL_CROSSING_FILE } from "./crossing/level-crossing.ts";
import { TRACK_CATALOG_FILE, TRACK_GATE_FILE } from "./verify/facts.ts";

const PIPELINE_DIRECTORY = "tools/asset-pipeline";
const VERIFIED_FACTS_DIRECTORY = "docs/verified-facts";

export const FIXTURES_DIRECTORY = "packages/test-fixtures";

export const BUNDLE_DATA_FILES = {
  palette: `${PIPELINE_DIRECTORY}/palette.json`,
  fixtureModels: `${PIPELINE_DIRECTORY}/fixture-models.json`,
  omrErrata: `${PIPELINE_DIRECTORY}/omr-errata.json`,
  assemblyCompositions: `${PIPELINE_DIRECTORY}/assembly-compositions.json`,
  omrLibrary: `${PIPELINE_DIRECTORY}/omr-library.json`,
  omrShapes: `${PIPELINE_DIRECTORY}/omr-shapes.json`,
  primitiveConnectors: `${PIPELINE_DIRECTORY}/primitive-connectors.json`,
  inferredConnectors: `${PIPELINE_DIRECTORY}/inferred-connectors.json`,
  sectionVocabulary: `${PIPELINE_DIRECTORY}/section-vocabulary.json`,
  flexibleDonors: "crates/brick-compile-cli/flexible-donors.json",
  lock: `${PIPELINE_DIRECTORY}/ldraw.lock.json`,
  libraryBakePin: `${PIPELINE_DIRECTORY}/library-bake.json`,
  libraryConnectorsPin: `${PIPELINE_DIRECTORY}/library-connectors.json`,
  libraryEndFaces: `${PIPELINE_DIRECTORY}/library-end-faces.json`,
  libraryMoves: `${PIPELINE_DIRECTORY}/library-moves.json`,
  libraryPins: `${PIPELINE_DIRECTORY}/library-pins.json`,
  librarySeats: `${PIPELINE_DIRECTORY}/library-seats.json`,
  shadowLibraryPin: `${PIPELINE_DIRECTORY}/shadow-library.json`,
  thirdPartyTrack: `${PIPELINE_DIRECTORY}/third-party-track.json`,
  blueBrickAliases: `${PIPELINE_DIRECTORY}/bluebrick-aliases.json`,
  geometry: `${VERIFIED_FACTS_DIRECTORY}/geometry.json`,
  trackCatalog: `${VERIFIED_FACTS_DIRECTORY}/${TRACK_CATALOG_FILE}`,
  trackGate: `${VERIFIED_FACTS_DIRECTORY}/${TRACK_GATE_FILE}`,
  levelCrossing: `${VERIFIED_FACTS_DIRECTORY}/${LEVEL_CROSSING_FILE}`,
  partRoles: `${VERIFIED_FACTS_DIRECTORY}/${PART_ROLES_FILE}`,
} as const;

export const BUNDLE_DATA_DIRECTORIES = {
  shadowPatches: `${PIPELINE_DIRECTORY}/shadow-patches`,
} as const;
