import type { PartShapeAsset } from "@brr/catalog";
import { PieceKind, isCustomPartId, type BundleColor, type PartRole } from "@brr/schema/bundle";
import { importedSha256 } from "@brr/schema/world";
import {
  CATEGORY_LABEL,
  PALETTE_CATEGORIES,
  colorNamer,
  type PaletteCategory,
} from "../catalog/palette-index.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import { partItemId, partTitle, type Placeable } from "../edit/placeable.ts";
import type { PieceElement } from "../edit/track-pieces.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";
import { partName } from "./part-labels.ts";

export type ShoppingSection = PaletteCategory | "models" | "rollingStock" | "parts";

const SHOPPING_SECTIONS: ReadonlyArray<ShoppingSection> = [
  ...PALETTE_CATEGORIES,
  "models",
  "rollingStock",
  "parts",
];

export const SHOPPING_SECTION_LABEL: Readonly<Record<ShoppingSection, string>> = {
  ...CATEGORY_LABEL,
  models: "My models",
  rollingStock: "Rolling stock",
  parts: "Loose parts",
};

interface ModelSections {
  readonly official: ShoppingSection;
  readonly imported: ShoppingSection;
}

const PLACED_SECTIONS: ModelSections = { official: "sets", imported: "models" };
const ROLLING_STOCK_SECTIONS: ModelSections = {
  official: "rollingStock",
  imported: "rollingStock",
};

const ROLE_SECTION: Readonly<Record<PartRole, ShoppingSection>> = {
  ground: "baseplates",
  road: "road",
  track: "track",
  wall: "parts",
  roof: "parts",
  detail: "parts",
  model: "parts",
};

interface ShoppingLine {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly thumbnail: string | null;
  readonly partsEach: number;
  readonly quantity: number;
}

export interface ShoppingGroup {
  readonly section: ShoppingSection;
  readonly lines: ReadonlyArray<ShoppingLine>;
}

export const TRACK_KIND_LABEL: Readonly<Record<PieceKind, string>> = {
  straight: "Straights",
  curve: "Curves",
  switch: "Switches",
  crossing: "Crossings",
};

export interface TrackNeeded {
  readonly kinds: ReadonlyArray<{ readonly kind: PieceKind; readonly quantity: number }>;
  readonly total: number;
  readonly inModels: number;
  readonly unknown: number;
}

export interface ShoppingList {
  readonly asSets: ReadonlyArray<ShoppingGroup>;
  readonly asParts: ReadonlyArray<ShoppingGroup>;
  readonly splitsSets: boolean;
  readonly trackNeeded: TrackNeeded | null;
}

type SectionLine = readonly [ShoppingSection, ShoppingLine];

const MOVED_TO_TITLE = "~Moved to ";
const LDRAW_UNLISTED_MARK = "~";
const LDRAW_NAMESPACE = "ldraw:";

const LABEL_ORDER = new Intl.Collator("en", { numeric: true });

function byLabel(a: ShoppingLine, b: ShoppingLine): number {
  return LABEL_ORDER.compare(a.label, b.label);
}

class LineTally {
  private readonly lines = new Map<string, SectionLine>();

  add(entry: SectionLine): void {
    const [, line] = entry;
    const counted = this.lines.get(line.key);
    if (!counted) {
      this.lines.set(line.key, entry);
      return;
    }
    const [section, first] = counted;
    this.lines.set(line.key, [section, { ...first, quantity: first.quantity + line.quantity }]);
  }

  clear(): void {
    this.lines.clear();
  }

  has(key: string): boolean {
    return this.lines.has(key);
  }

  groups(): ReadonlyArray<ShoppingGroup> {
    const entries = [...this.lines.values()];
    return SHOPPING_SECTIONS.flatMap((section) => {
      const lines = entries.flatMap(([of, line]) => (of === section ? [line] : []));
      return lines.length > 0 ? [{ section, lines: lines.toSorted(byLabel) }] : [];
    });
  }
}

export class ShoppingListBuilder {
  private readonly asSets = new LineTally();
  private readonly asParts = new LineTally();
  private splitsSets = false;
  private readonly trackKinds = new Map<PieceKind, number>();
  private trackTotal = 0;
  private trackInModels = 0;
  private trackUnknown = 0;
  private readonly thumbnails: ReadonlyMap<string, string | null>;
  private readonly officialSets: ReadonlySet<string>;
  private readonly colorName: (ldrawColor: number) => string;
  private titles: ReadonlyMap<string, string> | null = null;

  constructor(
    private readonly parts: ReadonlyArray<PartShapeAsset>,
    private readonly colors: ColorTable,
    bundleColors: ReadonlyArray<BundleColor>,
    items: ReadonlyArray<CatalogItemView>,
  ) {
    this.thumbnails = new Map(items.map((item) => [item.id, item.thumbnail]));
    this.officialSets = new Set(items.flatMap((item) => (item.officialSet ? [item.id] : [])));
    this.colorName = colorNamer(bundleColors);
  }

  addPlaced(placeable: Pick<Placeable, "id" | "label" | "parts">, quantity: number): void {
    this.addModel(placeable, quantity, PLACED_SECTIONS);
  }

  addRollingStock(placeable: Pick<Placeable, "id" | "label" | "parts">, quantity: number): void {
    this.addModel(placeable, quantity, ROLLING_STOCK_SECTIONS);
  }

  addTrack(partIndex: number, colorIndex: number, piece: PieceElement, quantity: number): void {
    this.addToBoth(this.partLine(partIndex, colorIndex, quantity, piece));
  }

  holds(add: (builder: ShoppingListBuilder) => void, key: string, setsAsParts: boolean): boolean {
    this.asSets.clear();
    this.asParts.clear();
    add(this);
    return (setsAsParts ? this.asParts : this.asSets).has(key);
  }

  addLaidTrackKind(kind: PieceKind, quantity: number): void {
    this.trackKinds.set(kind, (this.trackKinds.get(kind) ?? 0) + quantity);
    this.trackTotal += quantity;
  }

  addModelTrackKind(kind: PieceKind | "unknown", quantity: number): void {
    if (kind === "unknown") {
      this.trackUnknown += quantity;
      return;
    }
    this.addLaidTrackKind(kind, quantity);
    this.trackInModels += quantity;
  }

  list(): ShoppingList {
    const tracked = this.trackTotal > 0 || this.trackUnknown > 0;
    return {
      asSets: this.asSets.groups(),
      asParts: this.asParts.groups(),
      splitsSets: this.splitsSets,
      trackNeeded: tracked
        ? {
            kinds: PieceKind.options.map((kind) => ({
              kind,
              quantity: this.trackKinds.get(kind) ?? 0,
            })),
            total: this.trackTotal,
            inModels: this.trackInModels,
            unknown: this.trackUnknown,
          }
        : null,
    };
  }

  private addModel(
    placeable: Pick<Placeable, "id" | "label" | "parts">,
    quantity: number,
    sections: ModelSections,
  ): void {
    const { id, label, parts } = placeable;
    if (parts.count === 1 && !isCustomPartId(this.part(parts.partIndex[0] ?? 0).id)) {
      this.addToBoth(this.partLine(parts.partIndex[0] ?? 0, parts.colorIndex[0] ?? 0, quantity));
      return;
    }
    const model: ShoppingLine = {
      key: id,
      id,
      label,
      thumbnail: this.thumbnails.get(id) ?? null,
      partsEach: parts.count,
      quantity,
    };
    if (importedSha256(id) !== null && !this.officialSets.has(id)) {
      this.addToBoth([sections.imported, model]);
      return;
    }
    this.splitsSets = true;
    this.asSets.add([sections.official, model]);
    for (let i = 0; i < parts.count; i++) {
      this.asParts.add(this.partLine(parts.partIndex[i] ?? 0, parts.colorIndex[i] ?? 0, quantity));
    }
  }

  private addToBoth(entry: SectionLine): void {
    this.asSets.add(entry);
    this.asParts.add(entry);
  }

  private titleOf(partId: string): string | null {
    this.titles ??= new Map(this.parts.map((part) => [part.id, part.title]));
    const title = this.titles.get(partId)?.replaceAll(/\s+/gu, " ").trim() ?? "";
    return title === "" ? null : title;
  }

  private lineTitle(element: string, title: string): string {
    if (isCustomPartId(element)) return partName(element, title);
    if (title.startsWith(MOVED_TO_TITLE)) {
      const moved = title.slice(MOVED_TO_TITLE.length).trim();
      const current = this.titleOf(`${LDRAW_NAMESPACE}${moved}`);
      const named = current === null ? moved : `${moved} ${current}`;
      return `${named} (was ${element.replace(LDRAW_NAMESPACE, "")})`;
    }
    return partTitle(element, title.startsWith(LDRAW_UNLISTED_MARK) ? title.slice(1) : title);
  }

  private part(partIndex: number): PartShapeAsset {
    const part = this.parts[partIndex];
    if (!part) throw new RangeError(`part index ${partIndex} is not in the part table`);
    return part;
  }

  private partLine(
    partIndex: number,
    colorIndex: number,
    quantity: number,
    piece?: PieceElement,
  ): SectionLine {
    const part = this.part(partIndex);
    const ldrawColor = this.colors.codeAt(colorIndex);
    const { element, title } = piece ?? { element: part.id, title: part.title };
    const id = partItemId(part.id, ldrawColor);
    const colorName = this.colorName(ldrawColor);
    return [
      ROLE_SECTION[part.role],
      {
        key: partItemId(element, ldrawColor),
        id,
        label: `${this.lineTitle(element, title)}, ${colorName}`,
        thumbnail: this.thumbnails.get(id) ?? null,
        partsEach: 1,
        quantity,
      },
    ];
  }
}
