import {
  BUNDLE_LODS,
  FETCH_POOL,
  LINK_PROGRESS,
  PART_BUNDLE_LOADER,
  type ILinkProgress,
  type IPartBundleLoader,
  type FetchPool,
  type PackageAttribution,
} from "@brr/catalog";
import type { BundleLod } from "@brr/schema/bundle";
import { inject, injectable } from "inversify";
import { watchSilence } from "../edit/bundle-reach.ts";
import {
  buildCredits,
  creditsText,
  type CreditsView,
  type DataPackageCredit,
} from "./credits-view.ts";

export interface ICredits {
  load(): Promise<CreditsView>;
  loadReachable(): Promise<CreditsView>;
  exportText(view: CreditsView): string;
}

const CONNECTIVITY_PACKAGE = "Connectivity package";
const CONNECTIVITY_USE =
  "tier 1 connectors, where parts snap together, from LDCad shadow files and their patches, precomputed for library parts and fetched file by file from the same pinned set when a custom part from your own imported file has its connectors read";
const SECTION_VOCABULARY = "Section vocabulary";
const SECTION_VOCABULARY_USE =
  "the connector section sizes and lengths that connectors inferred from part geometry are identified against";

function distinctCredits(
  name: string,
  usedFor: string,
  packages: ReadonlyArray<PackageAttribution | null>,
): ReadonlyArray<DataPackageCredit> {
  const distinct = new Map<string, PackageAttribution>();
  for (const attributed of packages) {
    if (attributed === null) continue;
    distinct.set(JSON.stringify([attributed.licenses, attributed.attribution]), attributed);
  }
  return [...distinct.values()].map(({ licenses, attribution }) => ({
    name,
    usedFor,
    licenses,
    attribution,
  }));
}

@injectable()
export class CreditsService implements ICredits {
  constructor(
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(LINK_PROGRESS) private readonly link: ILinkProgress,
    @inject(FETCH_POOL) private readonly downloads: Pick<
      FetchPool,
      "noteStalled" | "restartStalled"
    >,
  ) {}

  async load(): Promise<CreditsView> {
    const [manifests, connectivity, vocabularies, imported] = await Promise.all([
      Promise.all(
        BUNDLE_LODS.map(async (lod) => ({ lod, manifest: await this.loader.loadManifest(lod) })),
      ),
      Promise.all(BUNDLE_LODS.map((lod) => this.loader.loadConnectivityAttribution(lod))),
      Promise.all(BUNDLE_LODS.map((lod) => this.loader.loadSectionVocabularyAttribution(lod))),
      this.loader.importContext("standard"),
    ]);
    return buildCredits(
      manifests,
      [
        ...distinctCredits(CONNECTIVITY_PACKAGE, CONNECTIVITY_USE, connectivity),
        ...distinctCredits(SECTION_VOCABULARY, SECTION_VOCABULARY_USE, vocabularies),
      ],
      imported.omrErrata,
    );
  }

  async loadReachable(): Promise<CreditsView> {
    this.downloads.restartStalled();
    const silence = Promise.withResolvers<null>();
    const stopWatching = watchSilence(this.link, () => {
      this.downloads.noteStalled();
      silence.resolve(null);
    });
    try {
      return await this.reachedBefore(silence.promise);
    } finally {
      stopWatching();
    }
  }

  private async reachedBefore(silence: Promise<null>): Promise<CreditsView> {
    const missing: string[] = [];
    const reached = async <T>(what: string, loads: () => Promise<T>): Promise<T | null> => {
      const found = await Promise.race([
        loads().then(
          (value) => ({ value }),
          () => null,
        ),
        silence,
      ]);
      if (found === null) missing.push(what);
      return found?.value ?? null;
    };
    const level = async (lod: BundleLod) => {
      const files = `${lod} LDraw files`;
      const connectors = `${lod} connector data`;
      const vocabularies = `${lod} section vocabulary`;
      const index = await Promise.race([this.loader.loadIndex(lod).catch(() => null), silence]);
      if (index === null) {
        missing.push(files, connectors, vocabularies);
        return { lod, held: null, connectivity: null, vocabulary: null };
      }
      const [manifest, connectivity, vocabulary] = await Promise.all([
        reached(files, () => this.loader.loadManifest(lod)),
        reached(connectors, () => this.loader.loadConnectivityAttribution(lod)),
        reached(vocabularies, () => this.loader.loadSectionVocabularyAttribution(lod)),
      ]);
      const held = manifest ?? { ...index, parts: [], credits: [] };
      return { lod, held, connectivity, vocabulary };
    };
    const [levels, errata] = await Promise.all([
      Promise.all(BUNDLE_LODS.map(level)),
      reached("corrections to More sets", async () => {
        const { omrErrata } = await this.loader.importContext("standard");
        return omrErrata;
      }),
    ]);
    const view = buildCredits(
      levels.flatMap(({ lod, held }) => (held === null ? [] : [{ lod, manifest: held }])),
      [
        ...distinctCredits(
          CONNECTIVITY_PACKAGE,
          CONNECTIVITY_USE,
          levels.map(({ connectivity }) => connectivity),
        ),
        ...distinctCredits(
          SECTION_VOCABULARY,
          SECTION_VOCABULARY_USE,
          levels.map(({ vocabulary }) => vocabulary),
        ),
      ],
      errata,
    );
    return { ...view, missing: missing.toSorted() };
  }

  exportText(view: CreditsView): string {
    return creditsText(view);
  }
}
