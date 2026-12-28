import {
  BundleIndex,
  BundleLod,
  BundleManifest,
  LevelCrossingFacts,
  LibraryEndFaces,
  LibraryPins,
  OmrLibraryPin,
  SectionVocabularyFile,
  TablePlane,
  TrackCatalog,
  type RailRides,
  PlanOutline,
  TrackStudSurface,
  type CatalogSourceUse,
  type CrosswalkFile,
  ElementExistence,
  type OmrErratum,
  type LibraryFilesFile,
  type Palette,
  type PaletteModel,
  type RealSetInputsFile,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { libraryFilesFile, readLibraryPaths } from "./library-files.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as v from "valibot";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES, FIXTURES_DIRECTORY } from "./bundle-data.ts";
import { bundleInputKey, remoteManifestFile } from "./bundle-key.ts";
import {
  incrementalCacheRoot,
  outlineCacheKey,
  readCachedJson,
  visibilityCacheDirectory,
  writeCachedJson,
} from "./bundle-incremental.ts";
import { buildTrackGeometry } from "./track/native-track.ts";
import {
  MILS_FIXTURES,
  renderCommittedFixtureAttribution,
  USER_FILES,
} from "./committed-fixture-attribution.ts";
import {
  bundleBuildKey,
  bundleOutputs,
  forgetBundleBuild,
  isBundleBuiltFrom,
  recordBundleBuild,
  type BundleBuildKey,
} from "./built-bundle.ts";
import { blueBrickParts, readBlueBrickAliases } from "./catalog/bluebrick-aliases.ts";
import { deriveCrosswalk, LDRAW_NAMESPACE, type LdrawPartFacts } from "./catalog/crosswalk.ts";
import {
  deriveElementExistence,
  type DerivedElementExistence,
} from "./catalog/element-existence.ts";
import {
  deriveAssemblyCompositions,
  readAssemblyCompositions,
} from "./catalog/assembly-compositions.ts";
import {
  catalogSources,
  compositionPins,
  crosswalkSources,
  ldrawArchivePath,
  readCrosswalkInputs,
  extractTopLevelParts,
  readElementsAndRelationships,
  readInventoryTables,
  readPartCategories,
  readPartGroups,
  readPartNames,
  readRebrickableParts,
  readSetCatalog,
} from "./catalog/inputs.ts";
import {
  erratumOf,
  inventoryErrata,
  isInventoryErratum,
  ldrawPartOf as ldrawPartForRebrickable,
} from "./catalog/inventory-errata.ts";
import {
  correctedModels,
  modelPartUses,
  rewrittenLines,
  type ErrataInputs,
} from "./catalog/native-omr-errata.ts";
import { attachRealSets, realSets, type RealSets } from "./catalog/real-sets.ts";
import { deriveRealSetInputs } from "./catalog/real-set-inputs.ts";
import { SetInventories } from "./catalog/set-inventory.ts";
import {
  deriveLibraryParts,
  readLibrarySeats,
  type DerivedLibraryParts,
} from "./catalog/library-parts.ts";
import { attachMovedFrom, readLibraryMoves } from "./catalog/moved-parts.ts";
import { attachPierCourseColors, libraryProducedColors } from "./catalog/pier-course-colors.ts";
import {
  attachPartCategories,
  paletteCategoryProblems,
  PART_CATEGORY_SOURCE,
  readLdrawCategories,
  type LdrawCategories,
} from "./catalog/part-categories.ts";
import { levelCrossingData, planOutlines } from "./crossing/level-crossing.ts";
import { studSurfaces } from "./crossing/stud-surface.ts";
import {
  derivePartRoles,
  readPartRoles,
  RoadCellsReport,
  type DerivedRole,
} from "./catalog/part-roles.ts";
import {
  auditSeeds,
  bundleRoots,
  catalogSourceDirectory,
  droppedPins,
  fetchAuditInputs,
  fetchCatalogSources,
  fetchClosure,
  lockDrift,
  modelPath,
  omrFiles,
  renderAttribution,
  renderModelAttribution,
  readUserFiles,
  restoreFiles,
  verifyAuditInputs,
  verifyCatalogSources,
  verifyClosure,
  verifyConnectivity,
  verifyModels,
  verifyOmrErrata,
  type CatalogLock,
  type ConnectivityLock,
  type InputLock,
  type ModelRoots,
  type UserFile,
} from "./fetch-ldraw.ts";
import {
  auditClosure,
  bundleClosure,
  directoryFiles,
  geometryClosure,
  pinnedDirectory,
  RestoredFiles,
  type BundleClosureRoots,
} from "./ldraw-closure.ts";
import {
  readE2eImports,
  unpinnedLibraryPicks,
  unpinnedWrittenNames,
  writtenLibraryReferences,
  type E2eImports,
} from "./e2e-imports.ts";
import { LdrawLibrary } from "./ldraw/library.ts";
import {
  producedColors,
  readProducedColorInputs,
  REBRICKABLE_EXPORT,
} from "./catalog/produced-colors.ts";
import { omrSetNumber, readSetExport, rebrickableSets } from "./catalog/rebrickable-sets.ts";
import {
  bundleTrackBrushes,
  deriveTrackBrushes,
  movedParts,
  readShortcut,
  readShortcutColorInputs,
  readTrackBrushInputs,
  shortcutColorSource,
  shortcutProducedColors,
  trackBrushSource,
} from "./catalog/track-brushes.ts";
import {
  deriveOmrSets,
  fetchOmrLibrary,
  omrLibraryProblems,
  omrModelSet,
  restoreOmrLibrary,
  type DerivedOmrSets,
} from "./catalog/omr-sets.ts";
import {
  deriveOmrShapes,
  omrShapesDrift,
  omrShapesText,
  readOmrShapes,
  shapeRules,
  type ShapeRules,
} from "./catalog/omr-shapes.ts";
import {
  readFixtureModels,
  readOmrErrata,
  readPalette,
  readPrimitiveTable,
  studPrimitives,
} from "./palette.ts";
import {
  attachCrosswalk,
  attachLibraryBake,
  attachLibraryConnectors,
  attachShadowLibrary,
  attachLibraryFiles,
  attachElementExistence,
  attachOmrErrata,
  attachLibraryParts,
  attachOmrSets,
  attachRealSetInputs,
  attachRollingDiagnostics,
  attachFlexibleDonors,
  attachSectionVocabulary,
  LIBRARY_FILES_FILE,
  MANIFEST_FILE,
  publishBundle,
  type PublishedBundle,
} from "./publish.ts";
import { attachRecords, type CatalogOutlines } from "./records.ts";
import { attachModelTrackPieces } from "./track/model-track.ts";
import { attachModelAssemblies } from "./catalog/model-assemblies.ts";
import {
  extractShadowArchive,
  pinnedShadowArchive,
  sectionVocabularyFile,
} from "./section-vocabulary.ts";
import { R2ObjectStore, sha256Hex } from "./r2.ts";
import { writeOrCheckPin } from "./pin-file.ts";
import { replaceDirectory, withRunDirectory } from "./catalog/run-directory.ts";
import { writeFileAtomically } from "./write-file-atomically.ts";
import { attachThumbnails, type RenderedThumbnail } from "./thumbnails/catalog-thumbnails.ts";
import { servedEncoding, storedEncodingNote } from "./put-if-absent.ts";
import { isPartBundlePublished, unservedManifests, uploadPartBundle } from "./remote-bundle.ts";
import {
  derivedTrack,
  derivedTrackCatalog,
  geometryReports,
  levelCrossingReports,
  partRolesReports,
  licenseAuditReport,
  magnetSeatReports,
  readSources,
  singlePartSceneReports,
  trackCatalogReports,
  trackGateCandidates,
  trackGateReports,
  writeReports,
} from "./verify/facts.ts";
import { runTrackGate } from "./track/track-gate.ts";
import { DerivedTablePlane } from "./verify/geometry-report.ts";
import { ldrawPartOf, type TrackCatalogReport } from "./track/track-catalog.ts";
import { auditBundleStuds, summarizeStudAudit } from "./verify/stud-audit-bundle.ts";
import {
  measuredCurveSources,
  partLibraries,
  readThirdPartyTrack,
  restoreAllThirdParty,
  THIRD_PARTY_CACHE_DIRECTORY,
  thirdPartyRoot as thirdPartyRootOf,
  verifyAllThirdParty,
} from "./third-party/third-party-sources.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(toolRoot, "..", "..");
const palettePath = join(repoRoot, BUNDLE_DATA_FILES.palette);
const primitiveTablePath = join(repoRoot, BUNDLE_DATA_FILES.primitiveConnectors);
const fixtureModelsPath = join(repoRoot, BUNDLE_DATA_FILES.fixtureModels);
const omrErrataPath = join(repoRoot, BUNDLE_DATA_FILES.omrErrata);
const assemblyCompositionsPath = join(repoRoot, BUNDLE_DATA_FILES.assemblyCompositions);
const omrLibraryPath = join(repoRoot, BUNDLE_DATA_FILES.omrLibrary);
const omrShapesPath = join(repoRoot, BUNDLE_DATA_FILES.omrShapes);
const lockPath = join(repoRoot, BUNDLE_DATA_FILES.lock);
const fixturesRoot = join(repoRoot, FIXTURES_DIRECTORY);
const ldrawRoot = join(repoRoot, ".cache", "ldraw");
const LDCONFIG_FILE = "LDConfig.ldr";
const omrErrataScratch = join(repoRoot, ".cache", "omr-errata");
const auditRoot = join(repoRoot, ".cache", "ldraw-audit");
const connectivityRoot = join(repoRoot, ".cache", "ldcad-shadow");
const bundleConnectivityRoot = join(repoRoot, ".cache", "ldcad-shadow-bundle");
const shadowLibraryRoot = join(repoRoot, ".cache", "ldcad-shadow-library");
const shadowPatchesRoot = join(repoRoot, BUNDLE_DATA_DIRECTORIES.shadowPatches);
const omrRoot = join(repoRoot, ".cache", "omr");
const omrLibraryRoot = join(repoRoot, ".cache", "omr-library");
const catalogRoot = join(repoRoot, ".cache", "catalog");
const modelRoots: ModelRoots = { omr: omrRoot, generated: fixturesRoot };
const PINNED_USER_FILES = [USER_FILES, MILS_FIXTURES];
const E2E_TESTS = join("tools", "e2e", "tests");
const verifiedFactsRoot = join(repoRoot, "docs", "verified-facts");
const bundleRoot = join(toolRoot, "dist", "bundle");
const inferredConnectorsPath = join(toolRoot, "inferred-connectors.json");
const thirdPartyTrackPath = join(repoRoot, BUNDLE_DATA_FILES.thirdPartyTrack);
const thirdPartyRoot = join(repoRoot, THIRD_PARTY_CACHE_DIRECTORY);
const tablePlaneRoot = join(repoRoot, ".cache", "table-plane");
const partRolesPath = join(repoRoot, BUNDLE_DATA_FILES.partRoles);

const InferredConnectors = v.object({
  cavityProbe: v.string(),
  axleProbe: v.string(),
  vocabularySnaps: v.array(v.string()),
});

async function inferredConnectors(): Promise<v.InferOutput<typeof InferredConnectors>> {
  return v.parse(InferredConnectors, JSON.parse(await readFile(inferredConnectorsPath, "utf8")));
}
const fixtureBundleRoot = join(toolRoot, "fixture-bundle");
const coverCachePrefix = join(toolRoot, "dist", "cover-cache-");

async function readLock(): Promise<InputLock> {
  return JSON.parse(await readFile(lockPath, "utf8")) as InputLock;
}

async function readOmrLibrary(): Promise<OmrLibraryPin> {
  return decodedOrThrow(
    decode(OmrLibraryPin, JSON.parse(await readFile(omrLibraryPath, "utf8"))),
    omrLibraryPath,
  );
}

async function omrShapeRules(): Promise<ShapeRules> {
  return shapeRules({
    trackCatalog: await readTrackCatalog(),
    endFacesPath: join(repoRoot, BUNDLE_DATA_FILES.libraryEndFaces),
  });
}

async function omrShapesCommand(check: boolean): Promise<void> {
  const pin = await readOmrLibrary();
  await restoreOmrLibrary(pin, omrLibraryRoot);
  const shapes = deriveOmrShapes(pin, omrLibraryRoot, await omrShapeRules());
  const text = omrShapesText(shapes);
  const shaped = Object.values(shapes.models).filter((model) => model.shape !== null).length;
  const summary = `${shaped} of ${Object.keys(shapes.models).length} OMR models shaped`;
  if (!check) {
    await writeFile(omrShapesPath, text);
    process.stdout.write(`wrote ${BUNDLE_DATA_FILES.omrShapes}: ${summary}\n`);
    return;
  }
  if (text !== (await readFile(omrShapesPath, "utf8"))) {
    process.stderr.write(
      `${BUNDLE_DATA_FILES.omrShapes} differs from the shapes the pinned OMR models give (${summary}); run omr-shapes and review the change\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${BUNDLE_DATA_FILES.omrShapes} matches: ${summary}\n`);
}

async function omrLibraryCommand(subcommand: string | undefined): Promise<void> {
  if (subcommand === "restore") {
    await restoreOmrLibrary(await readOmrLibrary(), omrLibraryRoot);
    process.stdout.write(`OMR library restored into ${omrLibraryRoot}\n`);
    return;
  }
  if (subcommand !== "fetch") {
    process.stderr.write("usage: cli.ts omr-library fetch|restore\n");
    process.exitCode = 2;
    return;
  }
  const pin = await fetchOmrLibrary((await readPalette(palettePath)).omrSource, omrLibraryRoot);
  await writeFile(omrLibraryPath, `${JSON.stringify(pin, null, 2)}\n`);
  process.stdout.write(`pinned ${Object.keys(pin.files).length} OMR models\n`);
}

async function paletteAndFixtureModels(palette: Palette): Promise<ReadonlyArray<PaletteModel>> {
  return [...palette.models, ...(await readFixtureModels(fixtureModelsPath)).models];
}

async function restoreModels(palette: Palette): Promise<void> {
  const { present, downloaded, pruned } = await restoreFiles(
    palette.omrSource,
    omrFiles(await paletteAndFixtureModels(palette), await readOmrErrata(omrErrataPath)),
    omrRoot,
  );
  process.stdout.write(
    `OMR models: ${present} present, ${downloaded} downloaded, ${pruned} pruned\n`,
  );
}

interface ClosureRoots {
  readonly bundle: BundleClosureRoots;
  readonly vocabularySnaps: ReadonlyArray<string>;
}

async function libraryListing(
  catalog: CatalogLock,
  source: InputLock["source"],
): Promise<ReadonlySet<string>> {
  return new Set(await readLibraryPaths(ldrawArchivePath(catalog, catalogRoot, source), source));
}

async function pinnedUserFiles(e2e: E2eImports): Promise<UserFile[]> {
  const directories = await Promise.all(
    PINNED_USER_FILES.map((directory) => readUserFiles(repoRoot, directory)),
  );
  const files = new Map<string, UserFile>();
  for (const file of [...directories.flat(), ...e2e.files]) {
    files.set(file.path, file);
  }
  return [...files.values()];
}

const RUST_TEST_LIBRARY_PARTS = ["3229bc04.dat", "3241ac04.dat"] as const;

async function closureRoots(
  palette: Palette,
  e2e: E2eImports,
  library: ReadonlySet<string>,
): Promise<ClosureRoots> {
  const models = await paletteAndFixtureModels(palette);
  const modelProblems = await verifyModels(models, modelRoots);
  if (modelProblems.length > 0) throw new Error(modelProblems.join("\n"));
  const corrected = await correctedModels(
    errataInputs(omrErrataPath, join(omrErrataScratch, "applied")),
  );
  const paletteModels = new Set(palette.models);
  const modelSources = await Promise.all(
    models.map((model) =>
      readFile(
        paletteModels.has(model)
          ? correctedPath(corrected, model.name)
          : modelPath(model, modelRoots),
        "utf8",
      ),
    ),
  );
  const inferred = await inferredConnectors();
  return {
    bundle: bundleRoots(
      palette,
      modelSources,
      studPrimitives(await readPrimitiveTable(primitiveTablePath)),
      [inferred.cavityProbe, inferred.axleProbe],
      await pinnedUserFiles(e2e),
      [
        ...e2e.picks.map(({ part }) => `${part}.dat`),
        ...writtenLibraryReferences(e2e.written, library),
        ...RUST_TEST_LIBRARY_PARTS,
        ...(await joiningParts()).map((part) => `${part}.dat`),
      ],
    ),
    vocabularySnaps: inferred.vocabularySnaps,
  };
}

async function fetchCommand(): Promise<void> {
  const palette = await readPalette(palettePath);
  const previous = await readLock();
  await restoreModels(palette);
  const e2e = await readE2eImports(repoRoot, E2E_TESTS);
  if (e2e.refused.length > 0) throw new Error(e2e.refused.join("\n"));
  const catalog = await fetchCatalogSources(palette.catalogSources, catalogRoot);
  const roots = await closureRoots(palette, e2e, await libraryListing(catalog, palette.source));
  const { closure, connectivity } = await fetchClosure(
    palette,
    roots.bundle,
    ldrawRoot,
    bundleConnectivityRoot,
    directoryFiles(shadowPatchesRoot),
  );
  const audit = await fetchAuditInputs(palette, auditRoot, connectivityRoot, roots.vocabularySnaps);
  const lock: InputLock = { ...closure, connectivity, audit, catalog };
  const dropped = droppedPins(previous, lock);
  if (dropped.length > 0) process.stderr.write(`${dropped.join("\n")}\n`);
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  await writeAttribution(lock, palette);
  process.stdout.write(`pinned ${Object.keys(lock.files).length} files\n`);
}

function restoredArchive(lock: InputLock, mirror: Palette["source"]): string | undefined {
  for (const [name, entry] of Object.entries(catalogLock(lock))) {
    const [file, ...others] = Object.keys(entry.files);
    if (file === undefined || others.length > 0 || entry.source.kind !== "github-archive") continue;
    if (entry.source.repo !== mirror.repo || entry.source.commit !== mirror.commit) continue;
    return join(catalogSourceDirectory(catalogRoot, name), file);
  }
  return undefined;
}

async function offlineDrift(palette: Palette, lock: InputLock, e2e: E2eImports): Promise<string[]> {
  const libraryArchive = restoredArchive(lock, palette.source);
  const shadowArchive = restoredArchive(lock, palette.connectivitySource);
  if (libraryArchive === undefined || shadowArchive === undefined) {
    return [palette.source, palette.connectivitySource]
      .filter((mirror) => restoredArchive(lock, mirror) === undefined)
      .map(
        (mirror) =>
          `no restored archive of ${mirror.repo}@${mirror.commit} to check ldraw.lock.json against offline; pin it under catalogSources`,
      );
  }
  const roots = await closureRoots(
    palette,
    e2e,
    await libraryListing(catalogLock(lock), lock.source),
  );
  const library = new RestoredFiles(libraryArchive, palette.source.root, [
    ...pinnedDirectory(ldrawRoot, lock.files),
    ...pinnedDirectory(auditRoot, lock.audit?.files),
  ]);
  const shadow = new RestoredFiles(shadowArchive, palette.connectivitySource.root, [
    ...pinnedDirectory(bundleConnectivityRoot, lock.connectivity?.files),
    ...pinnedDirectory(connectivityRoot, lock.audit?.connectivity.files),
  ]);
  return lockDrift(
    lock,
    palette,
    await bundleClosure(roots.bundle, library, shadow, directoryFiles(shadowPatchesRoot)),
    await auditClosure(auditSeeds(palette), roots.vocabularySnaps, library, shadow),
  );
}

async function writeAttribution(lock: InputLock, palette: Palette): Promise<void> {
  const attribution = [
    await renderAttribution(lock, ldrawRoot),
    await renderModelAttribution(
      await paletteAndFixtureModels(palette),
      modelRoots,
      await readOmrErrata(omrErrataPath),
    ),
    ...(await renderCommittedFixtureAttribution(
      repoRoot,
      connectivityLock(lock),
      await readThirdPartyTrack(thirdPartyTrackPath),
    )),
  ].join("\n");
  await writeFile(join(fixturesRoot, "ATTRIBUTION.md"), attribution);
}

async function attributionCommand(): Promise<void> {
  await writeAttribution(await readLock(), await readPalette(palettePath));
}

function connectivityLock(lock: InputLock): ConnectivityLock {
  if (lock.connectivity === undefined) {
    throw new Error("ldraw.lock.json pins no LDCad connectivity; run fetch-ldraw");
  }
  return lock.connectivity;
}

function catalogLock(lock: InputLock): CatalogLock {
  if (lock.catalog === undefined) {
    throw new Error("ldraw.lock.json has no catalog sources; run fetch-ldraw");
  }
  return lock.catalog;
}

async function restoreCatalog(lock: InputLock, use: CatalogSourceUse): Promise<void> {
  for (const [name, entry] of Object.entries(catalogLock(lock))) {
    if (entry.use !== use) continue;
    const { present, downloaded, pruned } = await restoreFiles(
      entry.source,
      entry.files,
      catalogSourceDirectory(catalogRoot, name),
    );
    process.stdout.write(
      `catalog ${name}: ${present} present, ${downloaded} downloaded, ${pruned} pruned\n`,
    );
  }
}

async function restoreCommand(): Promise<void> {
  const lock = await readLock();
  const targets = [
    { name: "bundle closure", source: lock.source, files: lock.files, directory: ldrawRoot },
    {
      name: "LDCad connectivity",
      source: connectivityLock(lock).source,
      files: connectivityLock(lock).files,
      directory: bundleConnectivityRoot,
    },
    ...(lock.audit === undefined
      ? []
      : [
          {
            name: "audit closure",
            source: lock.source,
            files: lock.audit.files,
            directory: auditRoot,
          },
          {
            name: "LDCad patches",
            source: lock.audit.connectivity.source,
            files: lock.audit.connectivity.files,
            directory: connectivityRoot,
          },
        ]),
  ];
  for (const { name, source, files, directory } of targets) {
    const { present, downloaded, pruned } = await restoreFiles(source, files, directory);
    process.stdout.write(
      `${name}: ${present} present, ${downloaded} downloaded, ${pruned} pruned\n`,
    );
  }
  await restoreModels(await readPalette(palettePath));
  await restoreAllThirdParty(await readThirdPartyTrack(thirdPartyTrackPath), thirdPartyRoot);
  await restoreCatalog(lock, "crosswalk");
  await restoreCatalog(lock, "inventory-check");
  await restoreCatalog(lock, "categories");
  await restoreCatalog(lock, "connectors");
  await restoreCatalog(lock, "sets");
}

async function verifyCommand(): Promise<void> {
  const palette = await readPalette(palettePath);
  const lock = await readLock();
  const e2e = await readE2eImports(repoRoot, E2E_TESTS);
  const problems = [
    ...(await verifyClosure(lock, ldrawRoot)),
    ...e2e.refused,
    ...unpinnedLibraryPicks(lock, e2e.picks),
    ...unpinnedWrittenNames(
      lock,
      e2e.written,
      await libraryListing(catalogLock(lock), lock.source),
    ),
    ...(await verifyConnectivity(
      connectivityLock(lock),
      palette.connectivitySource,
      bundleConnectivityRoot,
      lock.files,
    )),
    ...(await verifyModels(await paletteAndFixtureModels(palette), modelRoots)),
    ...(await verifyOmrErrata(
      await readOmrErrata(omrErrataPath),
      palette.models,
      modelRoots,
      await readOmrLibrary(),
    )),
    ...(await verifyCatalogSources(catalogLock(lock), catalogRoot, "crosswalk")),
    ...(await verifyCatalogSources(catalogLock(lock), catalogRoot, "inventory-check")),
    ...(await verifyCatalogSources(catalogLock(lock), catalogRoot, "categories")),
    ...(await verifyCatalogSources(catalogLock(lock), catalogRoot, "connectors")),
    ...(await verifyCatalogSources(catalogLock(lock), catalogRoot, "sets")),
    ...omrLibraryProblems(
      await readOmrLibrary(),
      palette.omrSource,
      await paletteAndFixtureModels(palette),
    ),
    ...(await verifyAllThirdParty(await readThirdPartyTrack(thirdPartyTrackPath), thirdPartyRoot)),
  ];
  if (problems.length === 0) problems.push(...(await offlineDrift(palette, lock, e2e)));
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    "LDraw inputs match ldraw.lock.json, omr-errata.json and omr-library.json, a fresh fetch from the current inputs would pin the same files, and third-party track matches third-party-track.json\n",
  );
}

function erratumKey({ model, line }: OmrErratum): string {
  return `${model}\u0000${line}`;
}

function errataInputs(omrErrata: string, out: string): ErrataInputs {
  return { palette: palettePath, omrErrata, omr: omrRoot, fixtures: fixturesRoot, out };
}

function correctedPath(corrected: ReadonlyMap<string, string>, name: string): string {
  const path = corrected.get(name);
  if (path === undefined) throw new Error(`omr-errata wrote no text for palette model ${name}`);
  return path;
}

async function inventoryErrataCommand(check: boolean): Promise<void> {
  await restoreCommand();
  const lock = await readLock();
  const catalog = catalogLock(lock);
  const palette = await readPalette(palettePath);
  const crosswalkInputs = await readCrosswalkInputs(catalog, catalogRoot, lock.source, ldrawRoot);
  const crosswalk = deriveCrosswalk(crosswalkInputs, crosswalkSources(catalog));
  const inventoryColors = crosswalkInputs.inventoryColors;
  const elementsAndRelationships = await readElementsAndRelationships(catalog, catalogRoot);
  const existence = new ElementExistence(
    deriveElementExistence({ crosswalk, inventoryColors, ...elementsAndRelationships }, {}).file,
  );
  const committedText = await readFile(omrErrataPath, "utf8");
  const committed = await readOmrErrata(omrErrataPath);
  const kept = committed.errata.filter((erratum) => !isInventoryErratum(erratum));
  const withSets = palette.models.flatMap((model) => {
    const set = model.origin === "omr" ? omrModelSet(model.file) : null;
    return set === null ? [] : [{ model, set }];
  });
  const geometryErrata = join(omrErrataScratch, "geometry-errata.json");
  await mkdir(omrErrataScratch, { recursive: true });
  await writeFile(geometryErrata, `${JSON.stringify({ errata: kept }, null, 2)}\n`);
  const corrected = await correctedModels(
    errataInputs(geometryErrata, join(omrErrataScratch, "geometry-applied")),
  );
  const native = modelPartUses(
    withSets.map(({ model }) => ({ name: model.name, path: correctedPath(corrected, model.name) })),
    await extractTopLevelParts(
      catalog,
      catalogRoot,
      lock.source,
      join(omrErrataScratch, "library"),
    ),
  );
  const usesOf = new Map(native.models.map(({ name, uses }) => [name, uses]));
  const models = withSets.map(({ model, set }) => ({
    name: model.name,
    file: model.file,
    sha256: model.sha256,
    set,
    uses: usesOf.get(model.name) ?? [],
  }));
  const generated = inventoryErrata({
    models,
    sameComponents: native.sameComponents,
    crosswalk,
    ldrawParts: crosswalkInputs.ldrawParts,
    partCategories: await readPartCategories(catalog, catalogRoot),
    relationships: elementsAndRelationships.relationships,
    existence,
    ...(await readInventoryTables(
      catalog,
      catalogRoot,
      models.map((model) => model.set),
    )),
  });
  const replacements = rewrittenLines(
    generated.drafts.map((draft) => ({ text: draft.from, ...draft.edit })),
  );
  const errata = generated.drafts.map((draft, index) => {
    const to = replacements[index];
    if (to === undefined) throw new Error(`${draft.model} line ${draft.line} was not rewritten`);
    return erratumOf(draft, to);
  });
  const taken = new Set(kept.map(erratumKey));
  const clashing = errata.filter((erratum) => taken.has(erratumKey(erratum)));
  const added = errata.filter((erratum) => !taken.has(erratumKey(erratum)));
  const text = `${JSON.stringify({ errata: [...kept, ...added] }, null, 2)}\n`;
  for (const erratum of clashing) {
    process.stdout.write(
      `${erratum.model} line ${erratum.line}: left out, another erratum already edits this line\n`,
    );
  }
  for (const pair of generated.skipped) {
    process.stdout.write(
      `${pair.model}: ${pair.part} in LDraw ${pair.ldrawColor} ×${pair.quantity} was never produced and gets no erratum: ${pair.reason}\n`,
    );
  }
  const kinds = (kind: string): number => added.filter((e) => e.evidence.kind === kind).length;
  const summary = `${kinds("inventory-colour")} inventory-colour and ${kinds("inventory-part")} inventory-part errata on ${new Set(added.map((e) => e.model)).size} models; ${generated.skipped.length} never-produced pairs left without one`;
  if (!check) {
    await writeFile(omrErrataPath, text);
    process.stdout.write(`wrote ${BUNDLE_DATA_FILES.omrErrata}: ${summary}\n`);
    return;
  }
  if (text !== committedText) {
    process.stderr.write(
      `${BUNDLE_DATA_FILES.omrErrata} differs from the inventory errata the pinned inventories give (${summary}); run inventory-errata and review the change\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${BUNDLE_DATA_FILES.omrErrata} matches: ${summary}\n`);
}

function paletteSets(palette: Palette): ReadonlyMap<string, string> {
  return new Map(
    palette.models.flatMap((model) => {
      const set = model.origin === "omr" ? omrModelSet(model.file) : null;
      return set === null ? [] : [[model.name, set] as const];
    }),
  );
}

function pinnedOmrSets(pin: OmrLibraryPin): ReadonlyArray<string> {
  return Object.keys(pin.files).flatMap((file) => {
    const set = omrModelSet(file);
    return set === null ? [] : [set];
  });
}

async function assemblyCompositionsCommand(check: boolean): Promise<void> {
  await restoreCommand();
  const lock = await readLock();
  const catalog = catalogLock(lock);
  const sets = new Set([
    ...paletteSets(await readPalette(palettePath)).values(),
    ...pinnedOmrSets(await readOmrLibrary()),
  ]);
  const crosswalkInputs = await readCrosswalkInputs(catalog, catalogRoot, lock.source, ldrawRoot);
  const crosswalk = deriveCrosswalk(crosswalkInputs, crosswalkSources(catalog));
  const inventories = new SetInventories(await readInventoryTables(catalog, catalogRoot, sets));
  const generated = deriveAssemblyCompositions({
    assemblies: [...sets].flatMap((set) => [
      ...(inventories.setInventory(set)?.parts.keys() ?? []),
    ]),
    crosswalk,
    ldrawParts: crosswalkInputs.ldrawParts,
    ldrawOf: (part) => ldrawPartForRebrickable(crosswalk, crosswalkInputs.ldrawParts, part),
    parts: await readRebrickableParts(catalog, catalogRoot),
    colors: crosswalkInputs.apiColors,
    pins: compositionPins(catalog),
  });
  for (const { assembly, reason } of generated.reported) {
    process.stdout.write(`${assembly}: left undecomposed, ${reason}\n`);
  }
  const text = `${JSON.stringify(generated, null, 2)}\n`;
  const summary = `${generated.compositions.length} assembly compositions, ${generated.reported.length} assemblies reported`;
  if (!check) {
    await writeFile(assemblyCompositionsPath, text);
    process.stdout.write(`wrote ${BUNDLE_DATA_FILES.assemblyCompositions}: ${summary}\n`);
    return;
  }
  const committed = await readFile(assemblyCompositionsPath, "utf8");
  if (text !== committed) {
    process.stderr.write(
      `${BUNDLE_DATA_FILES.assemblyCompositions} differs from the compositions the pinned inputs give (${summary}); run assembly-compositions and review the change\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${BUNDLE_DATA_FILES.assemblyCompositions} matches: ${summary}\n`);
}

async function sectionVocabularyCommand(check: boolean): Promise<void> {
  const lock = await readLock();
  await restoreCatalog(lock, "connectors");
  const archive = pinnedShadowArchive(catalogLock(lock));
  const files = await extractShadowArchive(
    join(catalogSourceDirectory(catalogRoot, archive.name), archive.file),
    archive.sha256,
    shadowLibraryRoot,
  );
  const derivedPath = join(shadowLibraryRoot, "..", "section-vocabulary.derived.json");
  runCargo([
    "run",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    "--bin",
    "section-vocabulary",
    "--",
    "--shadow",
    shadowLibraryRoot,
    "--out",
    derivedPath,
  ]);
  const derived = sectionVocabularyFile(archive, JSON.parse(await readFile(derivedPath, "utf8")));
  const committedPath = join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary);
  const summary = `${derived.sizes.length} sizes and ${derived.lengths.length} lengths from ${files} shadow files of ${archive.source.repo}@${archive.source.commit}`;
  const outcome = await writeOrCheckPin(committedPath, SectionVocabularyFile, derived, check);
  if (outcome === "written") {
    process.stdout.write(`wrote ${BUNDLE_DATA_FILES.sectionVocabulary}: ${summary}\n`);
  } else if (outcome === "differs") {
    process.stderr.write(
      `${BUNDLE_DATA_FILES.sectionVocabulary} differs from the vocabulary derived from the pinned shadow archive (${summary}); run section-vocabulary\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`${BUNDLE_DATA_FILES.sectionVocabulary} matches: ${summary}\n`);
  }
}

async function deriveRoadCells(): Promise<RoadCellsReport> {
  await mkdir(tablePlaneRoot, { recursive: true });
  const out = join(tablePlaneRoot, "road-cells.json");
  runCargo([
    "run",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    "--bin",
    "road-cells",
    "--",
    "--ldraw",
    ldrawRoot,
    "--palette",
    palettePath,
    "--primitives",
    primitiveTablePath,
    "--out",
    out,
  ]);
  return decodedOrThrow(decode(RoadCellsReport, JSON.parse(await readFile(out, "utf8"))), out);
}

async function deriveTablePlane(catalog: TrackCatalogReport): Promise<DerivedTablePlane> {
  await mkdir(tablePlaneRoot, { recursive: true });
  const catalogPath = join(tablePlaneRoot, "track-catalog.json");
  const derivedPath = join(tablePlaneRoot, "table-plane.json");
  await writeFile(
    catalogPath,
    `${JSON.stringify({ pieces: catalog.pieces.map(({ part }) => ({ part })) })}\n`,
  );
  runCargo([
    "run",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    "--bin",
    "table-plane",
    "--",
    "--ldraw",
    ldrawRoot,
    "--palette",
    palettePath,
    "--primitives",
    primitiveTablePath,
    "--inferred",
    inferredConnectorsPath,
    "--vocabulary",
    join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary),
    "--shadow",
    bundleConnectivityRoot,
    "--patches",
    shadowPatchesRoot,
    "--omr",
    omrRoot,
    "--omr-errata",
    omrErrataPath,
    "--fixtures",
    fixturesRoot,
    "--third-party",
    thirdPartyTrackPath,
    "--third-party-root",
    thirdPartyRoot,
    "--track-catalog",
    catalogPath,
    "--out",
    derivedPath,
  ]);
  return decodedOrThrow(
    decode(DerivedTablePlane, JSON.parse(await readFile(derivedPath, "utf8"))),
    derivedPath,
  );
}

const ldrawLibraryRoot = join(repoRoot, ".cache", "ldraw-library");

async function rideLibraryRoot(lock: InputLock): Promise<string> {
  const { extractLibrary, pinnedArchive } = await import("./library/ldraw-library.ts");
  const archive = pinnedArchive(lock);
  const directory = catalogSourceDirectory(catalogRoot, archive.name);
  await restoreFiles(archive.location, { [archive.file]: archive.sha256 }, directory);
  const extracted = await extractLibrary(join(directory, archive.file), lock, ldrawLibraryRoot);
  if (extracted.problems.length > 0) throw new Error(extracted.problems.join("; "));
  return ldrawLibraryRoot;
}

async function factsCommand(check: boolean): Promise<void> {
  const lock = await readLock();
  const palette = await readPalette(palettePath);
  const { audit } = lock;
  if (audit === undefined) throw new Error("ldraw.lock.json has no audit inputs; run fetch-ldraw");
  const connectivity = connectivityLock(lock);
  const omrModels = palette.models.filter((model) => model.origin === "omr");
  const thirdParty = await readThirdPartyTrack(thirdPartyTrackPath);
  const problems = [
    ...(await verifyClosure(lock, ldrawRoot)),
    ...(await verifyAuditInputs(audit, auditRoot, connectivityRoot)),
    ...(await verifyConnectivity(
      connectivity,
      palette.connectivitySource,
      bundleConnectivityRoot,
      lock.files,
    )),
    ...(await verifyModels(omrModels, modelRoots)),
    ...(await verifyAllThirdParty(thirdParty, thirdPartyRoot)),
  ];
  if (problems.length > 0) {
    process.stderr.write(
      `${problems.join("\n")}\nrun restore-ldraw to download the pinned inputs\n`,
    );
    process.exitCode = 1;
    return;
  }
  const auditLibrary = new LdrawLibrary([auditRoot]);
  const shadowLibrary = new LdrawLibrary([connectivityRoot]);
  const curveSources = measuredCurveSources(thirdParty, thirdPartyRoot);
  const measuredLibrary = new LdrawLibrary([auditRoot, ldrawRoot]);
  const gate = runTrackGate(trackGateCandidates(measuredLibrary, palette, curveSources), {
    ldraw: ldrawRoot,
    rideLibrary: await rideLibraryRoot(lock),
    palette: palettePath,
    primitives: primitiveTablePath,
  });
  const track = derivedTrack(palette.parts, curveSources, gate);
  const catalog = derivedTrackCatalog(
    measuredLibrary,
    track,
    await readFile(join(ldrawRoot, LDCONFIG_FILE), "utf8"),
  );
  const studs = studPrimitives(await readPrimitiveTable(primitiveTablePath));
  const tablePlane = await deriveTablePlane(catalog);
  const crossing = levelCrossingData(
    new LdrawLibrary([ldrawRoot, auditRoot]),
    palette,
    catalog.pieces,
    studs,
  );
  const roadCells = new Map(
    (await deriveRoadCells()).parts.map((reported) => [reported.part, reported.roadCells]),
  );
  const ramps = new Set(crossing.ramps.map((ramp) => ramp.part));
  const roles = derivePartRoles(
    palette.parts.map(({ id }) => {
      const part = `${LDRAW_NAMESPACE}${id}`;
      const cells = roadCells.get(part);
      if (cells === undefined) throw new Error(`road-cells reports nothing for ${part}`);
      return {
        part,
        track: track.parts.includes(id),
        roadCells: cells,
        standsOnlyOnTable: tablePlane.parts.includes(part),
        ramp: ramps.has(part),
      };
    }),
  );
  const reports = [
    licenseAuditReport({
      lock,
      audit,
      palette,
      bundleSources: await readSources(ldrawRoot, lock.files),
      auditSources: await readSources(auditRoot, audit.files),
      shadowSources: await readSources(connectivityRoot, audit.connectivity.files),
      auditLibrary,
      shadowLibrary,
    }),
    ...geometryReports(
      lock.source,
      measuredLibrary,
      shadowLibrary,
      studs,
      track.parts,
      catalog,
      tablePlane,
    ),
    ...trackGateReports(gate),
    ...singlePartSceneReports(new LdrawLibrary([ldrawRoot])),
    ...trackCatalogReports(measuredLibrary, catalog),
    ...levelCrossingReports(crossing, lock.source),
    ...partRolesReports(roles, lock.source),
    ...magnetSeatReports(
      lock,
      connectivity,
      new LdrawLibrary([ldrawRoot]),
      new LdrawLibrary([bundleConnectivityRoot]),
      await Promise.all(
        omrModels.map(async (model) => ({
          name: model.file,
          sha256: model.sha256,
          source: await readFile(modelPath(model, modelRoots), "utf8"),
        })),
      ),
    ),
  ];
  if (await writeReports(reports, verifiedFactsRoot, check)) process.exitCode = 1;
}

const CATALOG_ROLES: ReadonlySet<DerivedRole> = new Set(["ground", "road"]);

function producedColorSource(): string {
  const files = Object.values(REBRICKABLE_EXPORT)
    .map(({ file, sha256 }) => `${file} sha256 ${sha256}`)
    .join(", ");
  return `Rebrickable database export (${files}), docs/verified-facts.md S13; a colour counts only when its Rebrickable id and name equal an LDConfig code and name`;
}

async function shortcutDisplayColors(
  palette: Palette,
  roles: Awaited<ReturnType<typeof readPartRoles>>,
  rebrickableDirectory: string,
): Promise<ReadonlyMap<string, { ldraw: number; source: string }>> {
  const unshown = palette.parts.filter(
    (part) =>
      roles.get(`${LDRAW_NAMESPACE}${part.id}`) === "track" &&
      (part.displayColor === undefined || part.displayColor.source.startsWith(`${part.id}: `)),
  );
  if (unshown.length === 0) return new Map();
  const inputs = await readShortcutColorInputs(rebrickableDirectory, ldrawRoot);
  const moved = movedParts(await readLibraryMoves(join(repoRoot, BUNDLE_DATA_FILES.libraryMoves)));
  const names = new Map(inputs.ldrawColors.map((color) => [color.code, color]));
  const shortcuts = (
    await Promise.all(
      palette.parts
        .filter((part) => roles.get(`${LDRAW_NAMESPACE}${part.id}`) === "track")
        .map((part) => readShortcut(ldrawRoot, part.id, moved)),
    )
  ).flatMap((shortcut) => (shortcut ? [shortcut] : []));
  const shown = new Map<string, { ldraw: number; source: string }>();
  for (const part of unshown) {
    const shortcut = shortcuts.find((candidate) => candidate.ldraw === part.id);
    const [first] = shortcut ? shortcutProducedColors(shortcut, inputs, shortcuts) : [];
    if (!first) throw new Error(`no produced colour for track part ${part.id}`);
    const name = names.get(first.ldraw)?.name.replaceAll("_", " ") ?? String(first.ldraw);
    shown.set(part.id, {
      ldraw: first.ldraw,
      source: shortcutColorSource(part.id, first, name),
    });
  }
  return shown;
}

async function colorsCommand(
  rebrickableDirectory: string | undefined,
  check: boolean,
): Promise<void> {
  if (rebrickableDirectory === undefined) {
    throw new Error("usage: cli.ts colors <directory with the S13 Rebrickable export> [--check]");
  }
  const palette = await readPalette(palettePath);
  const roles = await readPartRoles(partRolesPath);
  const catalogParts = palette.parts.filter((part) => {
    const role = roles.get(`${LDRAW_NAMESPACE}${part.id}`);
    return role !== undefined && CATALOG_ROLES.has(role);
  });
  const report = producedColors(
    await readProducedColorInputs(
      rebrickableDirectory,
      ldrawRoot,
      catalogParts.map((part) => part.id),
    ),
  );
  for (const excluded of report.excluded) {
    process.stdout.write(
      `excluded ${excluded.part} colour ${excluded.rebrickableColor}: ${excluded.reason}\n`,
    );
  }
  const unproduced = [...report.parts].filter(([, entry]) => entry.colors.length === 0);
  if (unproduced.length > 0) {
    throw new Error(
      `no produced colour for ${unproduced.map(([id, entry]) => `${id} (${entry.rebrickable})`).join(", ")}`,
    );
  }
  const displayColors = await shortcutDisplayColors(palette, roles, rebrickableDirectory);
  const updated: Palette = {
    ...palette,
    producedColorSource: producedColorSource(),
    parts: palette.parts.map((part) => {
      const entry = report.parts.get(part.id);
      const shown = displayColors.get(part.id);
      const colored = shown ? { ...part, displayColor: shown } : part;
      return entry ? { ...colored, producedColors: entry } : colored;
    }),
  };
  const text = `${JSON.stringify(updated, null, 2)}\n`;
  if (check) {
    if (JSON.stringify(updated) !== JSON.stringify(palette)) {
      process.stderr.write("palette.json producedColors differ from the Rebrickable export\n");
      process.exitCode = 1;
    }
    return;
  }
  await writeFile(palettePath, text);
  process.stdout.write(`produced colours for ${report.parts.size} catalog parts\n`);
}

async function setsCommand(
  rebrickableDirectory: string | undefined,
  check: boolean,
): Promise<void> {
  if (rebrickableDirectory === undefined) {
    throw new Error("usage: cli.ts sets <directory with the S13 Rebrickable export> [--check]");
  }
  const palette = await readPalette(palettePath);
  const numbers = palette.models.flatMap((model) =>
    model.origin === "omr" ? [omrSetNumber(model.name)] : [],
  );
  const sets = rebrickableSets(await readSetExport(rebrickableDirectory), numbers);
  const updated: Palette = {
    ...palette,
    models: palette.models.map((model) => {
      const set = model.origin === "omr" ? sets.get(omrSetNumber(model.name)) : undefined;
      return set ? { ...model, set } : model;
    }),
  };
  if (check) {
    if (JSON.stringify(updated) !== JSON.stringify(palette)) {
      process.stderr.write("palette.json OMR sets differ from the Rebrickable export\n");
      process.exitCode = 1;
    }
    return;
  }
  await writeFile(palettePath, `${JSON.stringify(updated, null, 2)}\n`);
  process.stdout.write(`Rebrickable name, year and theme for ${sets.size} OMR sets\n`);
}

async function readTrackCatalog(): Promise<TrackCatalog> {
  const catalogPath = join(repoRoot, BUNDLE_DATA_FILES.trackCatalog);
  return decodedOrThrow(
    decode(TrackCatalog, JSON.parse(await readFile(catalogPath, "utf8"))),
    catalogPath,
  );
}

async function trackBrushesCommand(
  rebrickableDirectory: string | undefined,
  check: boolean,
): Promise<void> {
  if (rebrickableDirectory === undefined) {
    throw new Error(
      "usage: cli.ts track-brushes <directory with the S13 Rebrickable export> [--check]",
    );
  }
  const palette = await readPalette(palettePath);
  const catalog = await readTrackCatalog();
  const displayColors = new Map(
    palette.parts.flatMap((part) =>
      part.displayColor === undefined ? [] : [[part.id, part.displayColor.ldraw] as const],
    ),
  );
  const pieces = catalog.pieces.flatMap((piece) =>
    piece.thirdParty
      ? []
      : [{ id: piece.id, ldraw: ldrawPartOf(piece.part), kind: piece.kind, system: piece.system }],
  );
  const brushes = deriveTrackBrushes(
    palette.trackBrushes ?? [],
    await readTrackBrushInputs(
      rebrickableDirectory,
      ldrawRoot,
      pieces,
      displayColors,
      movedParts(await readLibraryMoves(join(repoRoot, BUNDLE_DATA_FILES.libraryMoves))),
    ),
  );
  const updated: Palette = {
    ...palette,
    trackBrushSource: trackBrushSource(),
    trackBrushes: [...brushes],
  };
  if (check) {
    if (JSON.stringify(updated) !== JSON.stringify(palette)) {
      process.stderr.write("palette.json track brushes differ from the Rebrickable export\n");
      process.exitCode = 1;
    }
    return;
  }
  await writeFile(palettePath, `${JSON.stringify(updated, null, 2)}\n`);
  for (const brush of brushes) {
    const systems = (brush.systems ?? []).map(({ system }) => system).join(", ") || "no systems";
    const colors = (brush.colors ?? []).map(({ ldraw }) => ldraw).join(", ") || "no colours";
    process.stdout.write(`track brush ${brush.name}: ${systems}; colours ${colors}\n`);
  }
}

const REPRODUCIBLE_CARGO = join(repoRoot, "tools", "cargo-reproducible.sh");

function runCargo(args: ReadonlyArray<string>): void {
  const result = spawnSync(REPRODUCIBLE_CARGO, args, { cwd: repoRoot, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`cargo ${args.join(" ")} exited with ${result.status}`);
}

async function fileSha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function trackCatalogParts(): Promise<ReadonlySet<string>> {
  const catalogPath = join(repoRoot, BUNDLE_DATA_FILES.trackCatalog);
  const catalog: unknown = JSON.parse(await readFile(catalogPath, "utf8"));
  return new Set(
    decodedOrThrow(decode(TrackCatalog, catalog), catalogPath).pieces.map((piece) => piece.part),
  );
}

async function addVerifiedFacts(directory: string, palettePathOfBuild: string): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const manifest: Record<string, unknown> = JSON.parse(await readFile(manifestPath, "utf8"));
  const catalogPath = join(repoRoot, BUNDLE_DATA_FILES.trackCatalog);
  const catalog: Record<string, unknown> = JSON.parse(await readFile(catalogPath, "utf8"));
  const manifestParts = decodedOrThrow(
    decode(v.pick(BundleManifest, ["parts"]), manifest),
    manifestPath,
  ).parts;
  const bundled = new Set(manifestParts.map((part) => part.id));
  const decodedCatalog = decodedOrThrow(decode(TrackCatalog, catalog), catalogPath);
  const missing = decodedCatalog.pieces
    .filter((piece) => !bundled.has(piece.id))
    .map((piece) => piece.id);
  if (missing.length > 0) {
    throw new Error(`track catalog pieces missing from the bundle: ${missing}`);
  }
  const displayColors = new Map(manifestParts.map((part) => [part.id, part.displayColor?.ldraw]));
  const trackBrushes = bundleTrackBrushes(
    await readPalette(palettePathOfBuild),
    decodedCatalog.pieces,
    (part) => displayColors.get(part),
  );
  const endFacesPath = join(repoRoot, BUNDLE_DATA_FILES.libraryEndFaces);
  const endFaces = decodedOrThrow(
    decode(LibraryEndFaces, JSON.parse(await readFile(endFacesPath, "utf8"))),
    endFacesPath,
  );
  const gatePath = join(repoRoot, BUNDLE_DATA_FILES.trackGate);
  const gate = decodedOrThrow(
    decode(TrackGateReport, JSON.parse(await readFile(gatePath, "utf8"))),
    gatePath,
  );
  const measuredTops = new Map(
    (Array.isArray(catalog["checks"]) ? (catalog["checks"] as unknown[]) : []).flatMap(
      (check): [string, string][] => {
        if (typeof check !== "object" || check === null) return [];
        const { id, railTopY } = check as Record<string, unknown>;
        return typeof id === "string" && typeof railTopY === "string" ? [[id, railTopY]] : [];
      },
    ),
  );
  const heights = new Map(
    manifestParts.map((part): [string, { undersideLdu: number; riseLdu: number }] => [
      part.id,
      { undersideLdu: -part.bounds.min[1], riseLdu: part.bounds.max[1] - part.bounds.min[1] },
    ]),
  );
  const bundledCatalog = {
    n: catalog["n"],
    pieces: (catalog["pieces"] as Record<string, unknown>[]).map((piece) => {
      const railTopY = measuredTops.get(String(piece["id"]));
      const height = heights.get(String(piece["part"]));
      const connectors = Array.isArray(piece["connectors"])
        ? (piece["connectors"] as Record<string, unknown>[])
        : [];
      const identified =
        connectors.length > 0 && connectors.every((connector) => connector["railPart"] !== null);
      if (height === undefined) return piece;
      return identified && railTopY !== undefined
        ? { ...piece, railTopY, ...height }
        : { ...piece, ...height };
    }),
    interlock: catalog["interlock"],
    contactColors: catalog["contactColors"],
    placedBy: endFaces.placed,
    railRides: railRidesOf(gate),
  };
  const trackGate = {
    railwayWheelsets: gate.pool.railway.map(railwayWheelset),
    endFaceParts: endFaces.parts,
    unsurveyedParts: endFaces.unreadable.map(({ part }) => part),
    subplacements: endFaces.subplacements ?? [],
    looseRails: endFaces.looseRails ?? [],
  };
  const geometryPath = join(repoRoot, BUNDLE_DATA_FILES.geometry);
  const geometry: Record<string, unknown> = JSON.parse(await readFile(geometryPath, "utf8"));
  const tablePlane = decodedOrThrow(decode(TablePlane, geometry["tablePlane"]), geometryPath);
  const crossingPath = join(repoRoot, BUNDLE_DATA_FILES.levelCrossing);
  const crossing = decodedOrThrow(
    decode(LevelCrossingFacts, JSON.parse(await readFile(crossingPath, "utf8"))),
    crossingPath,
  );
  const levelCrossing = { systems: crossing.systems, ramps: crossing.ramps };
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, trackCatalog: bundledCatalog, trackBrushes, trackGate, tablePlane, levelCrossing }, null, 2)}\n`,
  );
}

const TrackGateReport = v.object({
  pool: v.object({ railway: v.array(v.string()) }),
  parts: v.array(
    v.object({
      part: v.string(),
      ends: v.array(v.object({ libraryRiders: v.array(v.string()) })),
    }),
  ),
});

function railRidesOf(gate: v.InferOutput<typeof TrackGateReport>): RailRides[] {
  return gate.parts.flatMap(({ part, ends }) =>
    ends.some((end) => end.libraryRiders.length > 0)
      ? [{ railPart: part, ends: ends.map((end) => end.libraryRiders.toSorted()) }]
      : [],
  );
}
const WHEELSET_MARK = "#";

function railwayWheelset(entry: string): { readonly part: string; readonly wheelset: number } {
  const at = entry.lastIndexOf(WHEELSET_MARK);
  const wheelset = Number(entry.slice(at + 1));
  if (at < 0 || !Number.isInteger(wheelset)) {
    throw new Error(`${entry} names no wheelset of a part`);
  }
  return { part: entry.slice(0, at), wheelset };
}

const CachedOutlines = v.object({
  plan: v.array(v.tuple([v.string(), PlanOutline])),
  studSurfaces: v.array(v.tuple([v.string(), TrackStudSurface])),
});

async function cachedCatalogPlanOutlines(): Promise<CatalogOutlines> {
  buildTrackGeometry();
  const key = await outlineCacheKey(repoRoot, [ldrawRoot, thirdPartyRoot]);
  const path = join(incrementalCacheRoot(repoRoot), "outlines.json");
  const cached = v.safeParse(CachedOutlines, await readCachedJson(path, key));
  if (cached.success) {
    process.stdout.write(
      `plan outlines: reused ${cached.output.plan.length} outlines and ${cached.output.studSurfaces.length} stud surfaces\n`,
    );
    return {
      plan: new Map(cached.output.plan),
      studSurfaces: new Map(cached.output.studSurfaces),
    };
  }
  const outlines = await catalogPlanOutlines();
  await writeCachedJson(path, key, {
    plan: [...outlines.plan],
    studSurfaces: [...outlines.studSurfaces],
  });
  return outlines;
}

async function catalogPlanOutlines(): Promise<CatalogOutlines> {
  const catalogPath = join(repoRoot, BUNDLE_DATA_FILES.trackCatalog);
  const crossingPath = join(repoRoot, BUNDLE_DATA_FILES.levelCrossing);
  const catalog = decodedOrThrow(
    decode(TrackCatalog, JSON.parse(await readFile(catalogPath, "utf8"))),
    catalogPath,
  );
  const crossing = decodedOrThrow(
    decode(LevelCrossingFacts, JSON.parse(await readFile(crossingPath, "utf8"))),
    crossingPath,
  );
  const parts = new Set([
    ...catalog.pieces.map((piece) => piece.part),
    ...crossing.ramps.map((ramp) => ramp.part),
  ]);
  const outlines = new Map<string, PlanOutline>();
  const libraries = partLibraries(
    new LdrawLibrary([ldrawRoot]),
    await readThirdPartyTrack(thirdPartyTrackPath),
    thirdPartyRoot,
  );
  for (const [part, { rings, roundedLdu }] of planOutlines(libraries, [...parts])) {
    process.stdout.write(
      `plan outline ${part}: ${rings.length} rings, largest rounding ${roundedLdu} LDU\n`,
    );
    outlines.set(part, rings);
  }
  const studs = studPrimitives(await readPrimitiveTable(primitiveTablePath));
  const surfaces = new Map<string, TrackStudSurface>();
  const trackParts = [...new Set(catalog.pieces.map((piece) => piece.part))];
  const byLibrary = Map.groupBy(trackParts, (part) => libraries.library(part));
  const measured = new Map(
    [...byLibrary].flatMap(([library, grouped]) => {
      const found = studSurfaces(
        library,
        grouped.map((part) => libraries.file(part)),
        studs,
      );
      return grouped.map((part) => [part, found.get(libraries.file(part)) ?? null] as const);
    }),
  );
  for (const part of trackParts) {
    const surface = measured.get(part) ?? null;
    process.stdout.write(
      surface
        ? `stud surface ${part}: y ${surface.yLdu} LDU, ${surface.above.rings.length} rings above, largest rounding ${surface.above.roundedLdu} LDU\n`
        : `stud surface ${part}: no upward stud\n`,
    );
    if (surface) surfaces.set(part, { y: surface.yLdu, above: surface.above.rings });
  }
  return { plan: outlines, studSurfaces: surfaces };
}

const BYTES_PER_KB = 1024;
const MS_PER_SECOND = 1000;

function kb(bytes: number): string {
  return (bytes / BYTES_PER_KB).toFixed(1);
}

function reportThumbnails(
  lod: string,
  rendered: ReadonlyArray<RenderedThumbnail>,
  startedMs: number,
): void {
  if (rendered.length === 0) return;
  const bytes = rendered.reduce((sum, thumbnail) => sum + thumbnail.bytes, 0);
  const sizes = rendered.map((thumbnail) => thumbnail.bytes).toSorted((a, b) => a - b);
  const slowest = rendered.reduce((a, b) => (b.ms > a.ms ? b : a));
  process.stdout.write(
    `thumbnails ${lod}: ${rendered.length} items in ${((performance.now() - startedMs) / MS_PER_SECOND).toFixed(1)} s, ${kb(bytes)} KB total, ${kb(sizes[0] ?? 0)}–${kb(sizes.at(-1) ?? 0)} KB each (mean ${kb(bytes / rendered.length)} KB), slowest ${slowest.item} ${(slowest.ms / MS_PER_SECOND).toFixed(1)} s\n`,
  );
}

async function reportReusedBundle(buildKey: BundleBuildKey): Promise<void> {
  for (const lod of BundleLod.options) {
    const manifestPath = join(bundleRoot, lod, MANIFEST_FILE);
    const { bundleVersion } = decodedOrThrow(
      decode(
        v.pick(BundleIndex, ["bundleVersion"]),
        JSON.parse(await readFile(manifestPath, "utf8")),
      ),
      manifestPath,
    );
    process.stdout.write(
      `bundle ${lod} ${bundleVersion}: already built from input key ${buildKey.inputKey} in ${join(bundleRoot, lod)}\n`,
    );
  }
}

interface LodBuild {
  readonly palette: string;
  readonly out: string;
  readonly lod: BundleLod;
  readonly offersSearchFiles: boolean;
}

interface SharedBuild {
  readonly inputs: Omit<v.InferInput<typeof BundleIndex>["inputs"], "paletteSha256">;
  readonly crosswalk: CrosswalkFile;
  readonly coverCache: string;
  readonly visibilityCache: string;
  readonly ldrawParts: ReadonlyMap<string, LdrawPartFacts>;
  readonly categories: LdrawCategories;
  readonly libraryParts: DerivedLibraryParts;
  readonly libraryFiles: LibraryFilesFile;
  readonly elementExistence: DerivedElementExistence;
  readonly realSets: RealSets;
  readonly omrSets: DerivedOmrSets;
  readonly realSetInputs: RealSetInputsFile;
  readonly outlines: CatalogOutlines;
}

async function joiningParts(): Promise<ReadonlyArray<string>> {
  const path = join(repoRoot, BUNDLE_DATA_FILES.libraryPins);
  return decodedOrThrow(decode(LibraryPins, JSON.parse(await readFile(path, "utf8"))), path)
    .joining;
}

const SEARCH_FILES_LOD: BundleLod = "standard";

async function compileLod(build: LodBuild, shared: SharedBuild): Promise<void> {
  const { bundleVersion, files } = await replaceDirectory(build.out, (out) =>
    buildLod({ ...build, out }, shared),
  );
  process.stdout.write(
    `bundle ${build.lod} ${bundleVersion}: ${files} content-addressed files in ${build.out}\n`,
  );
}

async function buildLod(
  { palette, out, lod, offersSearchFiles }: LodBuild,
  shared: SharedBuild,
): Promise<PublishedBundle> {
  const libraryFilesPath = join(out, LIBRARY_FILES_FILE);
  await writeFile(libraryFilesPath, JSON.stringify(shared.libraryFiles));
  runCargo([
    "run",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    "--",
    "--ldraw",
    ldrawRoot,
    "--fixtures",
    fixturesRoot,
    "--omr",
    omrRoot,
    "--omr-errata",
    omrErrataPath,
    "--geometry",
    join(repoRoot, BUNDLE_DATA_FILES.geometry),
    "--palette",
    palette,
    "--primitives",
    primitiveTablePath,
    "--inferred",
    join(repoRoot, BUNDLE_DATA_FILES.inferredConnectors),
    "--vocabulary",
    join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary),
    "--shadow",
    bundleConnectivityRoot,
    "--patches",
    shadowPatchesRoot,
    "--out",
    out,
    "--lod",
    lod,
    "--cover-cache",
    shared.coverCache,
    "--visibility-cache",
    shared.visibilityCache,
    "--third-party",
    thirdPartyTrackPath,
    "--third-party-root",
    thirdPartyRoot,
    "--track-catalog",
    join(repoRoot, BUNDLE_DATA_FILES.trackCatalog),
    "--part-roles",
    partRolesPath,
    "--joining-parts",
    join(repoRoot, BUNDLE_DATA_FILES.libraryPins),
    "--library-files",
    libraryFilesPath,
  ]);
  await attachPierCourseColors(
    join(out, MANIFEST_FILE),
    libraryProducedColors(shared.libraryParts.file.parts, shared.crosswalk),
  );
  await attachSectionVocabulary(out, join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary));
  await attachFlexibleDonors(out, join(repoRoot, BUNDLE_DATA_FILES.flexibleDonors));
  await attachPartCategories(join(out, MANIFEST_FILE), shared.ldrawParts, shared.categories);
  await attachMovedFrom(
    join(out, MANIFEST_FILE),
    await readLibraryMoves(join(repoRoot, BUNDLE_DATA_FILES.libraryMoves)),
  );
  await addVerifiedFacts(out, palette);
  await attachModelTrackPieces(out, shared.ldrawParts);
  await attachModelAssemblies(out);
  await attachRealSets(out, shared.realSets, new ElementExistence(shared.elementExistence.file));
  await attachCrosswalk(out, shared.crosswalk);
  await attachElementExistence(out, shared.elementExistence.file);
  await attachOmrErrata(out, await readOmrErrata(omrErrataPath));
  if (offersSearchFiles) {
    await attachLibraryParts(out, shared.libraryParts.file);
    await attachOmrSets(out, shared.omrSets.file);
    await attachRealSetInputs(out, shared.realSetInputs);
  }
  await attachRecords(out, shared.outlines);
  await attachLibraryBake(out, join(repoRoot, BUNDLE_DATA_FILES.libraryBakePin));
  await attachLibraryConnectors(out, join(repoRoot, BUNDLE_DATA_FILES.libraryConnectorsPin));
  await attachShadowLibrary(out, join(repoRoot, BUNDLE_DATA_FILES.shadowLibraryPin));
  await attachLibraryFiles(out, shared.libraryFiles);
  await attachRollingDiagnostics(out);
  const started = performance.now();
  reportThumbnails(lod, await attachThumbnails(out, lod, () => performance.now()), started);
  const inputs = { ...shared.inputs, paletteSha256: await fileSha256(palette) };
  return publishBundle(out, inputs);
}

const LIBRARY_PART_SOURCES: ReadonlyArray<CatalogSourceUse> = [
  "crosswalk",
  "inventory-check",
  "categories",
];

function reportOmrSets({ report }: DerivedOmrSets): void {
  process.stdout.write(
    `OMR sets: ${report.sets} Rebrickable sets listed, ${report.modelledSets} with an OMR model the palette doesn't carry, in ${report.models} model files; ${report.inPalette} pinned files left out as the palette's own\n`,
  );
}

function reportElementExistence({ report }: DerivedElementExistence): void {
  process.stdout.write(
    `element existence: ${report.parts} Rebrickable parts the crosswalk maps, ${report.produced} produced (part, colour) pairs (${report.elementsOnly} found only in elements), ${report.relative} more through a print or mould relative in ${report.families} families, ${report.withoutColor} parts with no produced colour\n`,
  );
}

function reportLibraryParts({ report }: DerivedLibraryParts): void {
  process.stdout.write(
    `library parts: ${report.listed} of ${report.scanned} listed; left out ${report.unlisted} moved, alias, "~", baked-colour or inactive-category files, ${report.unofficial} unofficial, ${report.withoutRebrickable} without a Rebrickable part and ${report.withoutProducedColor} without a produced colour; ${report.withoutGroup} listed parts have no Rebrickable part category\n`,
  );
}

async function writeFixturePalette(palette: Palette, path: string): Promise<void> {
  const fixtures = await readFixtureModels(fixtureModelsPath);
  await writeFileAtomically(
    path,
    `${JSON.stringify({ ...palette, models: fixtures.models }, null, 2)}\n`,
  );
}

async function bundleCommand(): Promise<void> {
  await restoreCommand();
  await verifyCommand();
  if (process.exitCode) return;
  const buildKey = await bundleBuildKey(repoRoot);
  const fixturePalette = join(fixtureBundleRoot, "palette.json");
  const builds: ReadonlyArray<LodBuild> = bundleOutputs(toolRoot).map(({ lod, out, fixture }) => ({
    palette: fixture ? fixturePalette : palettePath,
    out,
    lod,
    offersSearchFiles: !fixture && lod === SEARCH_FILES_LOD,
  }));
  const outputs = builds.map((build) => build.out);
  if (await isBundleBuiltFrom(repoRoot, bundleRoot, BundleLod.options, outputs, buildKey)) {
    await reportReusedBundle(buildKey);
    return;
  }
  await forgetBundleBuild(bundleRoot);
  const palette = await readPalette(palettePath);
  const lock = await readLock();
  const catalog = catalogLock(lock);
  const crosswalkInputs = await readCrosswalkInputs(catalog, catalogRoot, lock.source, ldrawRoot);
  const derived = deriveCrosswalk(crosswalkInputs, crosswalkSources(catalog));
  const crosswalk = {
    ...derived,
    bluebrickParts: blueBrickParts(
      await readBlueBrickAliases(join(repoRoot, BUNDLE_DATA_FILES.blueBrickAliases)),
      derived.bricklinkParts,
      await trackCatalogParts(),
    ),
  };
  const categories = await readLdrawCategories(
    catalogSourceDirectory(catalogRoot, PART_CATEGORY_SOURCE),
  );
  const misfiled = paletteCategoryProblems(
    palette,
    await readPartRoles(partRolesPath),
    crosswalkInputs.ldrawParts,
    categories,
  );
  if (misfiled.length > 0) {
    throw new Error(`palette parts are uncategorized or misfiled:\n${misfiled.join("\n")}`);
  }
  runCargo(["build", "--release", "--quiet", "-p", "brick-compile-cli"]);
  await writeFixturePalette(palette, fixturePalette);
  const inputs = {
    ldraw: palette.source,
    omr: palette.omrSource,
    lockSha256: await fileSha256(lockPath),
  };
  const ldrawParts = crosswalkInputs.ldrawParts;
  const inventoryColors = crosswalkInputs.inventoryColors;
  const libraryParts = deriveLibraryParts(
    {
      ldrawParts,
      categories,
      crosswalk,
      inventoryColors,
      ldrawColors: new Set(crosswalkInputs.ldrawColors.map((color) => color.code)),
      partGroups: await readPartGroups(catalog, catalogRoot),
      partNames: await readPartNames(catalog, catalogRoot),
      unseated: await readLibrarySeats(join(repoRoot, BUNDLE_DATA_FILES.librarySeats)),
    },
    catalogSources(catalog, LIBRARY_PART_SOURCES),
  );
  reportLibraryParts(libraryParts);
  const elementsAndRelationships = await readElementsAndRelationships(catalog, catalogRoot);
  const elementExistence = deriveElementExistence(
    { crosswalk, inventoryColors, ...elementsAndRelationships },
    catalogSources(catalog, ["inventory-check"]),
  );
  reportElementExistence(elementExistence);
  const setOf = paletteSets(palette);
  const realSetInputs = {
    crosswalk,
    ldrawParts,
    partCategories: await readPartCategories(catalog, catalogRoot),
    relationships: elementsAndRelationships.relationships,
    compositions: await readAssemblyCompositions(assemblyCompositionsPath),
  };
  const realSetData = realSets({
    ...realSetInputs,
    tables: await readInventoryTables(catalog, catalogRoot, setOf.values()),
    setOf,
  });
  const shapes = await readOmrShapes(omrShapesPath);
  const drift = omrShapesDrift(shapes, await omrShapeRules());
  if (drift !== null) throw new Error(`${drift}; run omr-shapes`);
  const omrSets = deriveOmrSets(
    {
      pin: await readOmrLibrary(),
      palette: palette.models,
      shapes,
      ...(await readSetCatalog(catalog, catalogRoot)),
    },
    catalogSources(catalog, ["sets"]),
  );
  reportOmrSets(omrSets);
  const matchedSets = [
    ...setOf.values(),
    ...omrSets.file.models.set.flatMap((set) => {
      const number = omrSets.file.sets.number[set];
      return number === undefined ? [] : [number];
    }),
  ];
  const importSets = deriveRealSetInputs({
    sets: matchedSets,
    realSets: realSets({
      ...realSetInputs,
      tables: await readInventoryTables(catalog, catalogRoot, matchedSets),
      setOf: new Map(),
    }),
    crosswalk,
    compositions: realSetInputs.compositions,
    compositionsSha256: await fileSha256(assemblyCompositionsPath),
    sources: catalogSources(catalog, ["crosswalk", "inventory-check"]),
  });
  process.stdout.write(
    `real-set inputs: ${importSets.sets.number.length} sets, ${importSets.lines.part.length} inventory lines, ${importSets.parts.rebrickable.length} parts, ${importSets.assemblies.part.length} assemblies\n`,
  );
  const libraryArchive = ldrawArchivePath(catalog, catalogRoot, lock.source);
  const libraryPaths = await readLibraryPaths(libraryArchive, lock.source);
  const trackGatePath = join(repoRoot, BUNDLE_DATA_FILES.trackGate);
  const trackGate = decodedOrThrow(
    decode(TrackGateReport, JSON.parse(await readFile(trackGatePath, "utf8"))),
    trackGatePath,
  );
  const libraryFiles = libraryFilesFile(
    lock.source,
    libraryPaths,
    await geometryClosure(
      [
        ...studPrimitives(await readPrimitiveTable(primitiveTablePath)),
        basename((await inferredConnectors()).axleProbe),
        ...trackGate.pool.railway.map((entry) => `${ldrawPartOf(railwayWheelset(entry).part)}.dat`),
      ],
      new RestoredFiles(libraryArchive, lock.source.root, pinnedDirectory(ldrawRoot, lock.files)),
    ),
  );
  process.stdout.write(
    `library files: ${libraryPaths.length} listed, ${Object.keys(libraryFiles.texts).length} shipped\n`,
  );
  const outlines = await cachedCatalogPlanOutlines();
  const visibilityCache = await visibilityCacheDirectory(repoRoot);
  const shared = {
    inputs,
    visibilityCache,
    crosswalk,
    ldrawParts,
    categories,
    libraryParts,
    libraryFiles,
    elementExistence,
    realSets: realSetData,
    omrSets,
    realSetInputs: importSets,
    outlines,
  };
  await withRunDirectory(coverCachePrefix, async (coverCache) => {
    for (const build of builds) await compileLod(build, { ...shared, coverCache });
  });
  if (!(await studAuditCommand(undefined))) {
    throw new Error("the stud audit found the bundle's studs disagreeing with LDraw");
  }
  await recordBundleBuild(bundleRoot, BundleLod.options, buildKey);
}

const STUD_AUDIT_LOD: BundleLod = "standard";

async function studAuditCommand(out: string | undefined): Promise<boolean> {
  const thirdParty = await readThirdPartyTrack(thirdPartyTrackPath);
  const report = await auditBundleStuds(
    join(bundleRoot, STUD_AUDIT_LOD),
    new LdrawLibrary([
      ldrawRoot,
      ...thirdParty.sources.map((source) => thirdPartyRootOf(thirdPartyRoot, source)),
    ]),
    studPrimitives(await readPrimitiveTable(primitiveTablePath)),
  );
  if (out !== undefined) await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
  const summary = summarizeStudAudit(report);
  if (report.issues.length > 0) {
    process.stderr.write(summary);
    return false;
  }
  process.stdout.write(summary);
  return true;
}

const partBundleStorePath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");
function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

async function partBundleBucket(): Promise<string> {
  const store = await readFile(partBundleStorePath, "utf8").catch(() => {
    throw new Error(
      `${partBundleStorePath} is missing: apply the infra/cloudflare Terraform that creates the bucket first`,
    );
  });
  const { bucket_name: bucket } = JSON.parse(store) as { readonly bucket_name?: string };
  if (bucket === undefined) throw new Error(`${partBundleStorePath} has no bucket_name`);
  return bucket;
}

async function partBundlePublicUrl(): Promise<string | undefined> {
  const fromEnv = process.env["PART_BUNDLE_BASE_URL"];
  if (fromEnv) return fromEnv;
  const store = JSON.parse(await readFile(partBundleStorePath, "utf8")) as {
    readonly public_base_url?: string | null;
  };
  return store.public_base_url ?? undefined;
}

async function partBundleStore(): Promise<R2ObjectStore | undefined> {
  const tokenId = process.env["CLOUDFLARE_API_TOKEN_ID"];
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  if (!tokenId || !token) return undefined;
  const secretAccessKey = sha256Hex(token);
  if (process.env["GITHUB_ACTIONS"]) process.stdout.write(`::add-mask::${secretAccessKey}\n`);
  const endpoint =
    process.env["PART_BUNDLE_R2_ENDPOINT"] ||
    `https://${requiredEnv("CLOUDFLARE_ACCOUNT_ID")}.r2.cloudflarestorage.com`;
  return new R2ObjectStore({
    endpoint,
    bucket: await partBundleBucket(),
    credentials: { accessKeyId: tokenId, secretAccessKey },
  });
}

async function writeStepOutput(name: string, value: string): Promise<void> {
  const output = process.env["GITHUB_OUTPUT"];
  if (output) await appendFile(output, `${name}=${value}\n`);
}

function currentManifestFile(): string {
  return remoteManifestFile(bundleInputKey(repoRoot));
}

async function publishedCommand(): Promise<void> {
  const manifestFile = currentManifestFile();
  await writeStepOutput("manifest_file", manifestFile);
  const store = await partBundleStore();
  if (store === undefined) {
    process.stdout.write("part bundle store credentials are not set; nothing to publish to\n");
    await writeStepOutput("configured", "false");
    return;
  }
  const published = await isPartBundlePublished(store, BundleLod.options, manifestFile);
  process.stdout.write(`${manifestFile}: ${published ? "published" : "not published"}\n`);
  await writeStepOutput("configured", "true");
  await writeStepOutput("published", String(published));
}

async function uploadCommand(): Promise<void> {
  const store = await partBundleStore();
  if (store === undefined) {
    throw new Error("set CLOUDFLARE_API_TOKEN and CLOUDFLARE_API_TOKEN_ID");
  }
  const manifestFile = currentManifestFile();
  const encoding = await servedEncoding(store, await partBundlePublicUrl());
  process.stdout.write(storedEncodingNote(encoding));
  const { uploaded, present } = await uploadPartBundle(
    store,
    bundleRoot,
    BundleLod.options,
    manifestFile,
    encoding,
  );
  process.stdout.write(`${manifestFile}: ${uploaded} uploaded, ${present} already present\n`);
}

async function servedCommand(): Promise<void> {
  const manifestFile = currentManifestFile();
  const baseUrl = process.env["PART_BUNDLE_BASE_URL"];
  if (!baseUrl) {
    process.stdout.write(
      "PART_BUNDLE_BASE_URL is not set; the publish job checks the bucket itself\n",
    );
    await writeStepOutput("served", "false");
    return;
  }
  const missing = await unservedManifests(baseUrl, BundleLod.options, manifestFile);
  process.stdout.write(
    missing.length === 0
      ? `${manifestFile}: served from ${baseUrl}\n`
      : `${manifestFile}: not served: ${missing.join(", ")}\n`,
  );
  await writeStepOutput("served", String(missing.length === 0));
}

const command = process.argv[2];
switch (command) {
  case "fetch":
    await fetchCommand();
    break;
  case "restore":
    await restoreCommand();
    break;
  case "attribution":
    await attributionCommand();
    break;
  case "verify":
    await verifyCommand();
    break;
  case "bundle":
    await bundleCommand();
    break;
  case "facts":
    await factsCommand(process.argv.includes("--check"));
    break;
  case "stud-audit": {
    const outIndex = process.argv.indexOf("--out");
    const out = outIndex > 0 ? process.argv[outIndex + 1] : undefined;
    if (!(await studAuditCommand(out))) process.exitCode = 1;
    break;
  }
  case "omr-library":
    await omrLibraryCommand(process.argv[3]);
    break;
  case "omr-shapes":
    await omrShapesCommand(process.argv.includes("--check"));
    break;
  case "section-vocabulary":
    await sectionVocabularyCommand(process.argv.includes("--check"));
    break;
  case "inventory-errata":
    await inventoryErrataCommand(process.argv.includes("--check"));
    break;
  case "assembly-compositions":
    await assemblyCompositionsCommand(process.argv.includes("--check"));
    break;
  case "colors":
    await colorsCommand(
      process.argv.slice(3).find((arg) => !arg.startsWith("--")),
      process.argv.includes("--check"),
    );
    break;
  case "sets":
    await setsCommand(
      process.argv.slice(3).find((arg) => !arg.startsWith("--")),
      process.argv.includes("--check"),
    );
    break;
  case "track-brushes":
    await trackBrushesCommand(
      process.argv.slice(3).find((arg) => !arg.startsWith("--")),
      process.argv.includes("--check"),
    );
    break;
  case "published":
    await publishedCommand();
    break;
  case "upload":
    await uploadCommand();
    break;
  case "served":
    await servedCommand();
    break;
  default:
    process.stderr.write(
      "usage: cli.ts fetch|restore|attribution|verify|bundle|omr-library fetch|restore|omr-shapes [--check]|facts|inventory-errata [--check]|assembly-compositions [--check]|colors [--check]|sets <dir> [--check]|track-brushes <dir> [--check]|stud-audit [--out <file>]|served|published|upload\n",
    );
    process.exitCode = 2;
}
