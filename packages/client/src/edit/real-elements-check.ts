import type { IPartBundleLoader } from "@brr/catalog";
import {
  RealElementStandIns,
  realElementsOf,
  type Crosswalk,
  type RealElements,
} from "@brr/domain";
import { ElementExistence, type BundleLod } from "@brr/schema/bundle";
import { colorDisplayName } from "../catalog/palette-index.ts";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { errorText } from "./error-text.ts";
import type { Placeable } from "./placeable.ts";
import { placeableLines } from "./placeable-lines.ts";
import { partName } from "../bom/part-labels.ts";

export type RealElementsView =
  | {
      readonly kind: "checked";
      readonly result: RealElements;
      readonly colorNames: Readonly<Record<number, string>>;
      readonly customPartNames: Readonly<Record<string, string>>;
    }
  | { readonly kind: "unchecked"; readonly reason: string };

interface CheckTables {
  readonly crosswalk: Crosswalk;
  readonly existence: ElementExistence;
  readonly standIns: RealElementStandIns;
}

const NO_STAND_INS = new RealElementStandIns([]);

const NO_EXISTENCE_TABLE = "the part bundle carries no element-existence table";

export class RealElementsCheck {
  private readonly loader: Pick<
    IPartBundleLoader,
    "loadCrosswalk" | "loadElementExistence" | "loadIndex"
  >;
  private readonly catalog: Pick<IPlaceableCatalog, "parts" | "colors">;
  private readonly lod: BundleLod;
  private tables: Promise<CheckTables | null> | null = null;
  private loaded: CheckTables | null = null;
  private readonly results = new WeakMap<Placeable, RealElements>();

  constructor(
    loader: Pick<IPartBundleLoader, "loadCrosswalk" | "loadElementExistence" | "loadIndex">,
    catalog: Pick<IPlaceableCatalog, "parts" | "colors">,
    lod: BundleLod,
  ) {
    this.loader = loader;
    this.catalog = catalog;
    this.lod = lod;
  }

  async view(placeable: Placeable): Promise<RealElementsView> {
    let tables: CheckTables | null;
    try {
      tables = await this.loadTables();
    } catch (error) {
      return { kind: "unchecked", reason: `elements can't be checked: ${errorText(error)}` };
    }
    if (tables === null) return { kind: "unchecked", reason: NO_EXISTENCE_TABLE };
    const result = this.resultOf(placeable, tables);
    return {
      kind: "checked",
      result,
      colorNames: this.colorNamesOf(result),
      customPartNames: this.customPartNamesOf(result),
    };
  }

  async load(): Promise<boolean> {
    return (await this.loadTables()) !== null;
  }

  checked(placeable: Placeable): RealElements | null {
    return this.loaded === null ? null : this.resultOf(placeable, this.loaded);
  }

  standIns(): RealElementStandIns {
    return this.loaded?.standIns ?? NO_STAND_INS;
  }

  colorName(code: number): string | null {
    const colors = this.catalog.colors();
    const name = colors.nameOfCode(code);
    return name === null ? colors.fileColorName(code) : colorDisplayName(name);
  }

  private resultOf(placeable: Placeable, tables: CheckTables): RealElements {
    const known = this.results.get(placeable);
    if (known) return known;
    const lines = placeableLines(placeable, this.catalog.parts(), this.catalog.colors());
    const result = realElementsOf(lines, tables.crosswalk, tables.existence);
    this.results.set(placeable, result);
    return result;
  }

  private colorNamesOf(result: RealElements): Readonly<Record<number, string>> {
    const colors = this.catalog.colors();
    const names: Record<number, string> = {};
    for (const { ldrawColor } of [
      ...result.relative,
      ...result.neverProduced,
      ...result.unverifiable,
    ]) {
      const name = colors.nameOfCode(ldrawColor);
      const shown =
        name === null
          ? colors.fileColorName(ldrawColor)
          : `${colorDisplayName(name)} (${ldrawColor})`;
      if (shown !== null) names[ldrawColor] = shown;
    }
    return names;
  }

  private customPartNamesOf(result: RealElements): Readonly<Record<string, string>> {
    const parts = this.catalog.parts();
    const names: Record<string, string> = {};
    for (const { part, reason } of result.unverifiable) {
      if (reason !== "custom") continue;
      names[part] = partName(part, parts.find(({ id }) => id === part)?.title ?? null);
    }
    return names;
  }

  private loadTables(): Promise<CheckTables | null> {
    if (this.tables) return this.tables;
    const loading = Promise.all([
      this.loader.loadCrosswalk(this.lod),
      this.loader.loadElementExistence(this.lod),
      this.loader.loadIndex(this.lod),
    ]).then(([crosswalk, file, index]) => {
      this.loaded =
        file === null
          ? null
          : {
              crosswalk,
              existence: new ElementExistence(file),
              standIns: new RealElementStandIns(index.realElementStandIns ?? []),
            };
      return this.loaded;
    });
    this.tables = loading;
    loading.catch(() => {
      if (this.tables === loading) this.tables = null;
    });
    return loading;
  }
}
