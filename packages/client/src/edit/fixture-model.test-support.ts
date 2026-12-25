import { testRoads } from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type BricklinkPartCandidates,
  type CatalogCrosswalk,
  type CompiledPartGlb,
  type ConnectorLoad,
  type FetchPriority,
  type IAssetFetcher,
  type ImportContext,
  type IPartBundleLoader,
  type ModelBundle,
  type ModelRecord,
  type PackageAttribution,
  type PartBundle,
  type PartConnectors,
  type PartFilter,
  type PartMesh,
  type PartModel,
  type PartShapeRecord,
  type StudPrimitiveAsset,
} from "@brr/catalog";
import type {
  BundleIndex,
  BundleLod,
  BundleManifest,
  CatalogPart,
  ElementExistenceFile,
  LibraryPartsFile,
  OmrSetsFile,
  RealSetInputsFile,
  RollingDiagnosticsFile,
} from "@brr/schema/bundle";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { mainThreadModules } from "../client.module.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { modelPlaceable, type Placeable } from "./placeable.ts";

const fixtureBundleRoot = new URL(
  "../../../../tools/asset-pipeline/fixture-bundle/",
  import.meta.url,
);
const builtBundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);

function directoryFetcher(root: URL): IAssetFetcher {
  return {
    async bytes(path) {
      const buffer = await readFile(new URL(path, root));
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
    text: (path) => readFile(new URL(path, root), "utf8"),
  };
}

export function fixtureBundleFetcher(): IAssetFetcher {
  return directoryFetcher(fixtureBundleRoot);
}

export function builtBundleFetcher(): IAssetFetcher {
  return directoryFetcher(builtBundleRoot);
}

export function fixtureBundleLoader(): IPartBundleLoader {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(fixtureBundleFetcher());
  return container.get(PART_BUNDLE_LOADER);
}

export interface CheckedModel {
  readonly pending: Placeable;
  readonly checked: Placeable;
}

export async function fixtureModelChecks(name: string): Promise<CheckedModel> {
  const { bundle, model, entry } = await fixtureBundleLoader().loadModel("standard", name);
  const placeable = (studCover: PartModel["studCover"] | null): Placeable =>
    modelPlaceable(
      testRoads,
      `${entry.origin}:${name}`,
      name,
      name,
      { ...model, studCover },
      { name, source: entry.source, sections: model.sections },
      bundle.parts,
      new ColorTable(bundle),
      null,
    );
  return { pending: placeable(null), checked: placeable(model.studCover) };
}

export async function fixtureModel(name: string): Promise<Placeable> {
  const { bundle, model, entry } = await fixtureBundleLoader().loadModel("standard", name);
  return modelPlaceable(
    testRoads,
    `${entry.origin}:${name}`,
    name,
    name,
    model,
    { name, source: entry.source, sections: model.sections },
    bundle.parts,
    new ColorTable(bundle),
    null,
  );
}

export class ForwardingPartBundleLoader implements IPartBundleLoader {
  constructor(protected readonly inner: IPartBundleLoader) {}

  loadManifestFile(): Promise<string> {
    return this.inner.loadManifestFile();
  }

  loadIndex(lod: BundleLod): Promise<BundleIndex> {
    return this.inner.loadIndex(lod);
  }

  loadStudPrimitives(lod: BundleLod): Promise<ReadonlyArray<StudPrimitiveAsset>> {
    return this.inner.loadStudPrimitives(lod);
  }

  loadPartShapes(
    lod: BundleLod,
    parts: ReadonlyArray<CatalogPart>,
  ): Promise<ReadonlyArray<PartShapeRecord>> {
    return this.inner.loadPartShapes(lod, parts);
  }

  loadModelRecord(lod: BundleLod, name: string): Promise<ModelRecord> {
    return this.inner.loadModelRecord(lod, name);
  }

  loadPartMesh(lod: BundleLod, file: string, priority: FetchPriority): Promise<PartMesh> {
    return this.inner.loadPartMesh(lod, file, priority);
  }

  setPartMeshPriority(lod: BundleLod, file: string, priority: FetchPriority): void {
    this.inner.setPartMeshPriority(lod, file, priority);
  }

  loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null> {
    return this.inner.loadFarModelMesh(name, priority);
  }

  loadPartFiles(lod: BundleLod): Promise<ReadonlyMap<string, string>> {
    return this.inner.loadPartFiles(lod);
  }

  loadManifest(lod: BundleLod): Promise<BundleManifest> {
    return this.inner.loadManifest(lod);
  }

  load(lod: BundleLod, include: PartFilter): Promise<PartBundle> {
    return this.inner.load(lod, include);
  }

  loadModel(lod: BundleLod, name: string): Promise<ModelBundle> {
    return this.inner.loadModel(lod, name);
  }

  loadPartConnectors(lod: BundleLod, partId: string): Promise<PartConnectors | null> {
    return this.inner.loadPartConnectors(lod, partId);
  }

  readPartConnectors(lod: BundleLod, partId: string): Promise<ConnectorLoad> {
    return this.inner.readPartConnectors(lod, partId);
  }

  prefetchPartConnectors(lod: BundleLod): Promise<void> {
    return this.inner.prefetchPartConnectors(lod);
  }

  loadConnectivityAttribution(lod: BundleLod): Promise<PackageAttribution> {
    return this.inner.loadConnectivityAttribution(lod);
  }

  loadSectionVocabularyAttribution(lod: BundleLod): Promise<PackageAttribution | null> {
    return this.inner.loadSectionVocabularyAttribution(lod);
  }

  importContext(lod: BundleLod): Promise<ImportContext> {
    return this.inner.importContext(lod);
  }

  loadPartSet(
    lod: BundleLod,
    partIds: ReadonlyArray<string>,
    compiled: ReadonlyArray<CompiledPartGlb>,
  ): Promise<PartBundle> {
    return this.inner.loadPartSet(lod, partIds, compiled);
  }

  loadCrosswalk(lod: BundleLod): Promise<CatalogCrosswalk> {
    return this.inner.loadCrosswalk(lod);
  }

  loadBricklinkParts(lod: BundleLod): Promise<BricklinkPartCandidates> {
    return this.inner.loadBricklinkParts(lod);
  }

  loadBlueBrickParts(lod: BundleLod): Promise<Readonly<Record<string, string>>> {
    return this.inner.loadBlueBrickParts(lod);
  }

  loadRollingDiagnostics(lod: BundleLod): Promise<RollingDiagnosticsFile | null> {
    return this.inner.loadRollingDiagnostics(lod);
  }

  loadLibraryParts(lod: BundleLod): Promise<LibraryPartsFile | null> {
    return this.inner.loadLibraryParts(lod);
  }

  loadOmrSets(lod: BundleLod): Promise<OmrSetsFile | null> {
    return this.inner.loadOmrSets(lod);
  }

  loadRealSetInputs(lod: BundleLod): Promise<RealSetInputsFile | null> {
    return this.inner.loadRealSetInputs(lod);
  }

  loadElementExistence(lod: BundleLod): Promise<ElementExistenceFile | null> {
    return this.inner.loadElementExistence(lod);
  }
}

export class WithFixtureModels extends ForwardingPartBundleLoader {
  constructor(
    shipped: IPartBundleLoader,
    private readonly names: ReadonlyArray<string>,
    private readonly fixtures: IPartBundleLoader = fixtureBundleLoader(),
  ) {
    super(shipped);
  }

  override async loadIndex(lod: BundleLod): Promise<BundleIndex> {
    const [index, fixtures] = await Promise.all([
      this.inner.loadIndex(lod),
      this.fixtures.loadIndex(lod),
    ]);
    const added = fixtures.models.filter((entry) => this.names.includes(entry.name));
    return { ...index, models: [...index.models, ...added] };
  }

  override loadModelRecord(lod: BundleLod, name: string): Promise<ModelRecord> {
    return this.from(name).loadModelRecord(lod, name);
  }

  override loadFarModelMesh(name: string, priority: FetchPriority): Promise<PartMesh | null> {
    return this.from(name).loadFarModelMesh(name, priority);
  }

  override loadModel(lod: BundleLod, name: string): Promise<ModelBundle> {
    return this.from(name).loadModel(lod, name);
  }

  private from(name: string): IPartBundleLoader {
    return this.names.includes(name) ? this.fixtures : this.inner;
  }
}
