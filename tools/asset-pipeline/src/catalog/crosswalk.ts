import {
  CROSSWALK_FORMAT,
  type CrosswalkAssembly,
  type CrosswalkColor,
  type CrosswalkFile,
  type CrosswalkPart,
  type CrosswalkSheetColor,
  type CrosswalkSourcePin,
  type RebrickableVia,
  type RejectedAssemblyIds,
} from "@brr/schema/bundle";

export const LDRAW_NAMESPACE = "ldraw:";

const MOVED_PREFIX = "~Moved to ";
const UNLISTED_PREFIX = "~";
const FLEXIBLE_SECTION_QUALIFIER = "Flexible_Section";
const LDRAW_MAIN_COLOUR = 16;
const SHOPS = ["rebrickable", "bricklink"] as const;
const UNMAPPED_PART: CrosswalkPart = {
  rebrickable: null,
  bricklink: null,
  via: { rebrickable: null, bricklink: null },
};
const OBSOLETE_TITLE_SUFFIX = /\s*\(Obsolete\)\s*$/u;
const OBSOLETE_CATEGORY = "Obsolete";
const LEADING_NUMBER = /^\d+/u;
const MOULD_DETAIL = / with(?:out)? .*$/u;
const VARIANT_LETTER = /^[a-z]$/u;
const MIN_AGREEING_VARIANTS = 2;
const BRICKLINK_KEYWORD = "BrickLink";
const REBRICKABLE_KEYWORD = "Rebrickable";
const LDRAW_KEYWORD_VIA = "ldraw-keyword";
const BRICKLINK_STICKER_SHEET = /stk\d+[a-z]?$/u;
const HISTORY_SEPARATOR = /[\s,;:()]+/u;
const STICKER_SHORTCUT_CATEGORY = "Sticker Shortcut";

export interface ApiPart {
  readonly r: string;
  readonly b: ReadonlyArray<string>;
  readonly l: ReadonlyArray<string>;
}

export interface ApiColor {
  readonly id: number;
  readonly name: string;
  readonly external_ids: Readonly<
    Record<string, { readonly ext_ids: ReadonlyArray<number | null> } | undefined>
  >;
}

export interface LdrawComponent {
  readonly id: string;
  readonly color: number;
}

export interface LdrawPartFacts {
  readonly title: string;
  readonly category?: string;
  readonly keywords: ReadonlyArray<string>;
  readonly ldrawOrg: string;
  readonly license: string;
  readonly components: ReadonlyArray<LdrawComponent>;
  readonly history?: ReadonlyArray<string>;
  readonly aliasOf?: string;
}

export interface CrosswalkInputs {
  readonly apiParts: ReadonlyArray<ApiPart>;
  readonly apiColors: ReadonlyArray<ApiColor>;
  readonly rebrickableParts: ReadonlySet<string>;
  readonly ldrawParts: ReadonlyMap<string, LdrawPartFacts>;
  readonly stickers: ReadonlySet<string>;
  readonly inventoryColors: ReadonlyMap<string, ReadonlyMap<number, number>>;
  readonly ldrawColors: ReadonlyArray<{ readonly code: number; readonly name: string }>;
}

const REBRICKABLE_UNKNOWN_COLOR = -1;
const REBRICKABLE_ANY_COLOR = 9999;
const REBRICKABLE_PLACEHOLDER_COLORS: ReadonlySet<number> = new Set([
  REBRICKABLE_UNKNOWN_COLOR,
  REBRICKABLE_ANY_COLOR,
]);
const EXPANDED_ORG_KINDS: ReadonlySet<string> = new Set(["Shortcut", "Alias"]);

function idsNamedBy(keywords: ReadonlyArray<string>, system: string): string[] {
  const wanted = system.toLowerCase();
  return keywords.flatMap((keyword) => {
    const [name, id, ...rest] = keyword.split(/\s+/u);
    return name?.toLowerCase() === wanted && id !== undefined && rest.length === 0 ? [id] : [];
  });
}

function keywordIds(facts: LdrawPartFacts | undefined, system: string): string[] {
  return idsNamedBy(facts?.keywords ?? [], system);
}

export function expandsToComponents(facts: LdrawPartFacts | undefined): boolean {
  if (facts?.category === STICKER_SHORTCUT_CATEGORY) return true;
  return (facts?.ldrawOrg.split(/\s+/u) ?? []).some((kind) => EXPANDED_ORG_KINDS.has(kind));
}

export function movedTarget(facts: LdrawPartFacts | undefined): string | undefined {
  if (!facts?.title.startsWith(MOVED_PREFIX)) return undefined;
  return facts.title
    .slice(MOVED_PREFIX.length)
    .trim()
    .replace(/\.dat$/iu, "");
}

function isObsolete(facts: LdrawPartFacts | undefined): boolean {
  if (!facts?.title.startsWith(UNLISTED_PREFIX)) return false;
  return OBSOLETE_TITLE_SUFFIX.test(facts.title) || facts.category === OBSOLETE_CATEGORY;
}

function drawsPieceOfPart(facts: LdrawPartFacts | undefined): boolean {
  if (facts === undefined) return false;
  if (facts.ldrawOrg.split(/\s+/u).includes(FLEXIBLE_SECTION_QUALIFIER)) return true;
  return (
    facts.title.startsWith(UNLISTED_PREFIX) &&
    movedTarget(facts) === undefined &&
    !isObsolete(facts)
  );
}

function replacementTitle(title: string): string {
  return title
    .replace(UNLISTED_PREFIX, "")
    .replace(OBSOLETE_TITLE_SUFFIX, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function replacementKey(id: string, title: string): string | undefined {
  const number = LEADING_NUMBER.exec(id)?.[0];
  return number === undefined ? undefined : `${number}\u0000${replacementTitle(title)}`;
}

function withoutVariantLetter(id: string): string {
  return VARIANT_LETTER.test(id.slice(-1)) ? id.slice(0, -1) : id;
}

function describesSameShape(obsoleteTitle: string, currentTitle: string): boolean {
  const shape = replacementTitle(obsoleteTitle).replace(MOULD_DETAIL, "");
  return `${replacementTitle(currentTitle)} `.startsWith(`${shape} `);
}

const SHOP_KEYWORDS = [REBRICKABLE_KEYWORD, BRICKLINK_KEYWORD] as const;

function namesSheet(system: string, id: string): boolean {
  return system !== BRICKLINK_KEYWORD || BRICKLINK_STICKER_SHEET.test(id);
}

function sheetIdsBySystem(inputs: CrosswalkInputs): ReadonlyMap<string, ReadonlySet<string>> {
  const stickers = [...inputs.stickers].map((id) => inputs.ldrawParts.get(id));
  return new Map(
    SHOP_KEYWORDS.map((system) => [
      system,
      new Set(
        stickers
          .flatMap((sticker) => keywordIds(sticker, system))
          .filter((id) => namesSheet(system, id)),
      ),
    ]),
  );
}

function withSheetIdsOnStickers(inputs: CrosswalkInputs): CrosswalkInputs {
  const { ldrawParts, stickers } = inputs;
  const sheets = sheetIdsBySystem(inputs);
  const isSheetKeyword = (keyword: string): boolean =>
    SHOP_KEYWORDS.some((system) =>
      idsNamedBy([keyword], system).some((id) => sheets.get(system)?.has(id) ?? false),
    );
  const placedStickers = (facts: LdrawPartFacts): string[] =>
    sortedUnique(facts.components.map(({ id }) => canonicalTarget(id, ldrawParts))).filter((id) =>
      stickers.has(id),
    );
  const parts = new Map(ldrawParts);
  const sheetsPlacedWith = new Map<string, string[]>();
  for (const [id, facts] of ldrawParts) {
    const placed = stickers.has(id) ? [] : placedStickers(facts);
    const stripped = facts.keywords.filter(isSheetKeyword);
    if (placed.length === 0 || stripped.length === 0) continue;
    const keywords = facts.keywords.filter((keyword) => !stripped.includes(keyword));
    parts.set(id, { ...facts, keywords });
    for (const sticker of placed) {
      pushTo(sheetsPlacedWith, sticker, stripped.toSorted().join("\n"));
    }
  }
  for (const [sticker, placings] of sheetsPlacedWith) {
    const facts = parts.get(sticker);
    const [sheet = "", ...others] = sortedUnique(placings);
    const keywords = sheet.split("\n");
    const named = SHOP_KEYWORDS.some((system) => keywordIds(facts, system).length > 0);
    const inBothShops = SHOP_KEYWORDS.every((system) => idsNamedBy(keywords, system).length > 0);
    if (facts === undefined || named || others.length > 0 || !inBothShops) continue;
    parts.set(sticker, { ...facts, keywords: [...facts.keywords, ...keywords] });
  }
  return { ...inputs, ldrawParts: parts };
}

function sortedUnique<T extends string | number>(values: Iterable<T>): T[] {
  return [...new Set(values)].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const NOT_A_FILE_NAME = /[\s/\\]/u;

function isLdrawFileName(id: string): boolean {
  return id !== "" && !NOT_A_FILE_NAME.test(id);
}

interface AssemblyIds {
  readonly rebrickable: Map<string, Set<string>>;
  readonly bricklink: Map<string, Set<string>>;
}

type AssemblyIdsByPiece = ReadonlyMap<string, AssemblyIds>;

function addAssemblyId(ids: Map<string, Set<string>>, id: string, assembly: string): void {
  const holders = ids.get(id) ?? new Set<string>();
  holders.add(assembly);
  ids.set(id, holders);
}

function assemblyIdsByPiece(inputs: CrosswalkInputs): AssemblyIdsByPiece {
  const bricklinkOf = new Map<string, ReadonlyArray<string>>();
  const rebrickableOf = new Map<string, string[]>();
  for (const part of inputs.apiParts) {
    bricklinkOf.set(part.r, part.b);
    for (const bricklink of part.b) pushTo(rebrickableOf, bricklink, part.r);
  }
  const byPiece = new Map<string, AssemblyIds>();
  for (const [assembly, facts] of inputs.ldrawParts) {
    if (facts.components.length < 2) continue;
    const ownRebrickable = keywordIds(facts, REBRICKABLE_KEYWORD);
    const ownBrickLink = keywordIds(facts, BRICKLINK_KEYWORD);
    if (ownRebrickable.length === 0 && ownBrickLink.length === 0) continue;
    const rebrickable = sortedUnique([
      ...ownRebrickable,
      ...ownBrickLink.flatMap((id) => rebrickableOf.get(id) ?? []),
    ]);
    const bricklink = sortedUnique([
      ...ownBrickLink,
      ...ownRebrickable.flatMap((id) => bricklinkOf.get(id) ?? []),
    ]);
    for (const { id: piece } of facts.components) {
      if (piece === assembly) continue;
      const ids = byPiece.get(piece) ?? { rebrickable: new Map(), bricklink: new Map() };
      for (const id of rebrickable) addAssemblyId(ids.rebrickable, id, assembly);
      for (const id of bricklink) addAssemblyId(ids.bricklink, id, assembly);
      byPiece.set(piece, ids);
    }
  }
  return byPiece;
}

function namesAssemblyOf(
  byPiece: AssemblyIdsByPiece,
  piece: string,
  system: "rebrickable" | "bricklink",
  id: string,
): boolean {
  return byPiece.get(piece)?.[system].has(id) ?? false;
}

class AssemblyRejections {
  private readonly rebrickable = new Set<string>();
  private readonly bricklink = new Set<string>();
  private readonly assemblies = new Set<string>();
  private readonly piece: string;
  private readonly byPiece: AssemblyIdsByPiece;

  constructor(piece: string, byPiece: AssemblyIdsByPiece) {
    this.piece = piece;
    this.byPiece = byPiece;
  }

  keeps(system: "rebrickable" | "bricklink", id: string): boolean {
    const holders = this.byPiece.get(this.piece)?.[system].get(id);
    if (!holders) return true;
    this[system].add(id);
    for (const holder of holders) this.assemblies.add(holder);
    return false;
  }

  dropsWith(system: "rebrickable" | "bricklink", id: string): void {
    this[system].add(id);
  }

  summary(): { rejectedAssemblyIds?: RejectedAssemblyIds } {
    if (this.assemblies.size === 0) return {};
    return {
      rejectedAssemblyIds: {
        assemblies: [...this.assemblies].toSorted().map((id) => LDRAW_NAMESPACE + id),
        rebrickable: [...this.rebrickable].toSorted(),
        bricklink: [...this.bricklink].toSorted(),
      },
    };
  }
}

function isUnresolved(part: CrosswalkPart): boolean {
  return (
    part.rebrickable === null &&
    part.bricklink === null &&
    part.components === undefined &&
    part.rebrickableAlternatives === undefined &&
    part.bricklinkAlternatives === undefined &&
    part.rejectedAssemblyIds === undefined &&
    part.pieceOfPart === undefined
  );
}

function rejectsIdsOf(part: CrosswalkPart, other: CrosswalkPart): boolean {
  const { rebrickable = [], bricklink = [] } = part.rejectedAssemblyIds ?? {};
  return (
    (other.rebrickable !== null && rebrickable.includes(other.rebrickable)) ||
    (other.bricklink !== null && bricklink.includes(other.bricklink))
  );
}

class PartResolver {
  private readonly rebrickableByLdraw = new Map<string, string[]>();
  private readonly bricklinkByRebrickable = new Map<string, ReadonlyArray<string>>();
  private readonly rebrickableByBrickLink = new Map<string, string[]>();
  private readonly replacementsByTitle = new Map<string, string[]>();
  private readonly currentByTitle = new Map<string, string[]>();
  private readonly variantsByName = new Map<string, string[]>();
  private readonly canonicalByTitle = new Map<string, string[]>();
  private readonly pieces = new Map<string, boolean>();
  private readonly inputs: CrosswalkInputs;
  private readonly assemblyIds: AssemblyIdsByPiece;

  constructor(inputs: CrosswalkInputs, assemblyIds: AssemblyIdsByPiece) {
    this.inputs = inputs;
    this.assemblyIds = assemblyIds;
    for (const part of inputs.apiParts) {
      this.bricklinkByRebrickable.set(part.r, part.b);
      for (const ldraw of part.l.filter(isLdrawFileName)) {
        pushTo(this.rebrickableByLdraw, ldraw, part.r);
      }
      for (const bricklink of part.b) pushTo(this.rebrickableByBrickLink, bricklink, part.r);
    }
    for (const [id, facts] of inputs.ldrawParts) {
      if (fileKind(facts) !== "canonical") continue;
      const key = replacementKey(id, facts.title);
      if (key !== undefined) pushTo(this.replacementsByTitle, key, id);
      pushTo(this.canonicalByTitle, replacementTitle(facts.title).toLowerCase(), id);
      pushTo(this.currentByTitle, replacementTitle(facts.title), id);
      if (VARIANT_LETTER.test(id.slice(-1))) pushTo(this.variantsByName, id.slice(0, -1), id);
    }
  }

  private candidates(
    id: string,
    seen: ReadonlySet<string>,
    rejections: AssemblyRejections,
  ): { readonly ids: string[]; readonly via: RebrickableVia } | null {
    const facts = this.inputs.ldrawParts.get(id);
    const fromApi = this.rebrickableByLdraw.get(id) ?? [];
    if (fromApi.length > 0) return { ids: sortedUnique(fromApi), via: "rebrickable-api" };
    const fromKeyword = keywordIds(facts, REBRICKABLE_KEYWORD).filter(
      (rb) => this.inputs.rebrickableParts.has(rb) && rejections.keeps("rebrickable", rb),
    );
    if (fromKeyword.length > 0) return { ids: sortedUnique(fromKeyword), via: "ldraw-keyword" };
    const throughBrickLink = keywordIds(facts, BRICKLINK_KEYWORD)
      .filter((bricklink) => rejections.keeps("bricklink", bricklink))
      .flatMap((bricklink) => this.rebrickableByBrickLink.get(bricklink) ?? []);
    if (throughBrickLink.length > 0) {
      return { ids: sortedUnique(throughBrickLink), via: "bricklink-keyword" };
    }
    const target = movedTarget(facts);
    if (target !== undefined && !seen.has(target)) {
      const moved = this.candidates(target, new Set([...seen, target]), rejections);
      if (moved) return { ids: moved.ids, via: `moved:${target}` };
    }
    return null;
  }

  private choose(id: string, ids: ReadonlyArray<string>): string | null {
    const named = keywordIds(this.inputs.ldrawParts.get(id), REBRICKABLE_KEYWORD).filter((rb) =>
      ids.includes(rb),
    );
    if (named.length === 1) return named[0] ?? null;
    if (ids.length === 1) return ids[0] ?? null;
    return ids.includes(id) ? id : null;
  }

  private keptRebrickable(chosen: string | null, rejections: AssemblyRejections): string | null {
    if (chosen === null || !rejections.keeps("rebrickable", chosen)) return null;
    const rejectedBrickLink = (this.bricklinkByRebrickable.get(chosen) ?? []).filter(
      (bricklink) => !rejections.keeps("bricklink", bricklink),
    );
    if (rejectedBrickLink.length === 0) return chosen;
    rejections.dropsWith("rebrickable", chosen);
    return null;
  }

  resolve(id: string): CrosswalkPart {
    const own = this.resolveFile(id);
    const target = canonicalTarget(id, this.inputs.ldrawParts);
    return target === id ? own : this.completedByMove(own, target);
  }

  private completedByMove(own: CrosswalkPart, target: string): CrosswalkPart {
    const moved = this.resolveFile(target);
    const agrees = (["rebrickable", "bricklink"] as const).every(
      (system) => own[system] === null || own[system] === moved[system],
    );
    if (!agrees || own.components !== undefined || rejectsIdsOf(own, moved)) return own;
    return {
      ...moved,
      via: {
        rebrickable: own.via.rebrickable ?? (moved.rebrickable === null ? null : `moved:${target}`),
        bricklink: moved.via.bricklink,
      },
    };
  }

  private resolveFile(id: string): CrosswalkPart {
    const direct = this.resolveDirect(id);
    if (!isUnresolved(direct) || !isObsolete(this.inputs.ldrawParts.get(id))) return direct;
    return (
      this.fromReplacement(id, this.sameTitleReplacement(id)) ??
      this.fromReplacement(id, this.sameNumberReplacement(id)) ??
      this.fromReplacement(id, this.renumberedReplacement(id)) ??
      this.fromAgreeingVariants(id) ??
      this.fromReplacement(id, this.linkedReplacement(id)) ??
      direct
    );
  }

  private sameTitleReplacement(id: string): string | undefined {
    const facts = this.inputs.ldrawParts.get(id);
    const key = facts === undefined ? undefined : replacementKey(id, facts.title);
    const candidates = key === undefined ? [] : (this.replacementsByTitle.get(key) ?? []);
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  private sameNumberReplacement(id: string): string | undefined {
    const title = this.inputs.ldrawParts.get(id)?.title ?? "";
    const number = withoutVariantLetter(id);
    const sold = sortedUnique(this.variantsByName.get(number) ?? []).flatMap((variant) => {
      const { rebrickable } = this.resolveDirect(variant);
      return rebrickable === null ? [] : [{ variant, rebrickable }];
    });
    const agree = sold.every(
      ({ variant, rebrickable }) =>
        rebrickable === number &&
        describesSameShape(title, this.inputs.ldrawParts.get(variant)?.title ?? ""),
    );
    return agree ? sold[0]?.variant : undefined;
  }

  private renumberedReplacement(id: string): string | undefined {
    const title = this.inputs.ldrawParts.get(id)?.title;
    const titled =
      title === undefined ? [] : (this.currentByTitle.get(replacementTitle(title)) ?? []);
    const [only] = titled;
    if (titled.length !== 1 || only === undefined) return undefined;
    const { rebrickable, bricklink } = this.resolveDirect(only);
    return rebrickable === id || bricklink === id ? only : undefined;
  }

  private linkedReplacement(id: string): string | undefined {
    const facts = this.inputs.ldrawParts.get(id);
    if (facts === undefined) return undefined;
    const candidates = this.canonicalByTitle.get(replacementTitle(facts.title).toLowerCase()) ?? [];
    const [replacement] = candidates;
    if (candidates.length !== 1 || replacement === undefined) return undefined;
    return this.linksTo(id, facts, replacement) ? replacement : undefined;
  }

  private linksTo(id: string, facts: LdrawPartFacts, replacement: string): boolean {
    if (facts.aliasOf === replacement) return true;
    const target = this.inputs.ldrawParts.get(replacement);
    if (
      keywordIds(target, BRICKLINK_KEYWORD).includes(id) ||
      keywordIds(target, REBRICKABLE_KEYWORD).includes(id)
    ) {
      return true;
    }
    return (target?.history ?? []).some((line) =>
      line
        .toLowerCase()
        .split(HISTORY_SEPARATOR)
        .some((word) => word.replace(/\.+$/u, "").replace(/\.dat$/u, "") === id),
    );
  }

  private fromReplacement(id: string, replacement: string | undefined): CrosswalkPart | null {
    if (replacement === undefined) return null;
    const { rebrickable, bricklink } = this.resolveDirect(replacement);
    if (rebrickable === null && bricklink === null) return null;
    const rejections = new AssemblyRejections(id, this.assemblyIds);
    if (rebrickable !== null && !rejections.keeps("rebrickable", rebrickable)) return null;
    if (bricklink !== null && !rejections.keeps("bricklink", bricklink)) return null;
    const via = `obsolete:${replacement}`;
    return {
      rebrickable,
      bricklink,
      via: {
        rebrickable: rebrickable === null ? null : via,
        bricklink: bricklink === null ? null : via,
      },
    };
  }

  private fromAgreeingVariants(id: string): CrosswalkPart | null {
    const variants = sortedUnique(this.variantsByName.get(id) ?? []);
    if (variants.length < MIN_AGREEING_VARIANTS) return null;
    const named = variants.map((variant) =>
      keywordIds(this.inputs.ldrawParts.get(variant), BRICKLINK_KEYWORD),
    );
    const agreed = sortedUnique(named.flat());
    const [bricklink] = agreed;
    if (bricklink === undefined || agreed.length !== 1 || named.some((ids) => ids.length !== 1)) {
      return null;
    }
    if (!new AssemblyRejections(id, this.assemblyIds).keeps("bricklink", bricklink)) return null;
    const rebrickableAlternatives = sortedUnique(
      variants.flatMap((variant) => {
        const { rebrickable } = this.resolveDirect(variant);
        return rebrickable === null ? [] : [rebrickable];
      }),
    );
    return {
      rebrickable: null,
      bricklink,
      via: { rebrickable: null, bricklink: `variants:${variants.join("+")}` },
      ...(rebrickableAlternatives.length > 0 ? { rebrickableAlternatives } : {}),
    };
  }

  private resolveDirect(id: string): CrosswalkPart {
    const rejections = new AssemblyRejections(id, this.assemblyIds);
    const found = this.candidates(id, new Set([id]), rejections);
    const rebrickable = this.keptRebrickable(found ? this.choose(id, found.ids) : null, rejections);
    const keywordBrickLink = keywordIds(this.inputs.ldrawParts.get(id), BRICKLINK_KEYWORD).filter(
      (bricklink) => rejections.keeps("bricklink", bricklink),
    );
    const apiBrickLink =
      rebrickable === null ? [] : [...(this.bricklinkByRebrickable.get(rebrickable) ?? [])];
    const bricklinkCandidates = apiBrickLink.length > 0 ? apiBrickLink : keywordBrickLink;
    const bricklink =
      bricklinkCandidates.find((candidate) => keywordBrickLink.includes(candidate)) ??
      bricklinkCandidates[0] ??
      null;
    const rebrickableAlternatives = (found?.ids ?? []).filter((other) => other !== rebrickable);
    const bricklinkAlternatives = sortedUnique(bricklinkCandidates).filter(
      (other) => other !== bricklink,
    );
    const via: CrosswalkPart["via"] = {
      rebrickable: found?.via ?? null,
      bricklink:
        bricklink === null ? null : apiBrickLink.length > 0 ? "rebrickable-api" : "ldraw-keyword",
    };
    return {
      rebrickable,
      bricklink,
      via,
      ...(rebrickableAlternatives.length > 0 ? { rebrickableAlternatives } : {}),
      ...(bricklinkAlternatives.length > 0 ? { bricklinkAlternatives } : {}),
      ...rejections.summary(),
      ...this.componentsOrPiece(id, rebrickable, bricklink),
      ...(this.namesItsSheet(id, via, rebrickable, bricklink)
        ? { stickerSheet: true as const }
        : {}),
      ...(this.isUnsoldSticker(id, rebrickable, bricklink) ? { notSoldAlone: true as const } : {}),
    };
  }

  private componentsOrPiece(
    id: string,
    rebrickable: string | null,
    bricklink: string | null,
  ): Pick<CrosswalkPart, "components" | "pieceOfPart"> {
    const expanded = this.components(id, rebrickable);
    const sold = rebrickable !== null || bricklink !== null || expanded.components !== undefined;
    return !sold && drawsPieceOfPart(this.inputs.ldrawParts.get(id))
      ? { pieceOfPart: true }
      : expanded;
  }

  private isPieceOfPart(id: string): boolean {
    const known = this.pieces.get(id);
    if (known !== undefined) return known;
    const piece = this.resolve(id).pieceOfPart === true;
    this.pieces.set(id, piece);
    return piece;
  }

  private isUnsoldSticker(
    id: string,
    rebrickable: string | null,
    bricklink: string | null,
  ): boolean {
    return this.inputs.stickers.has(id) && rebrickable === null && bricklink === null;
  }

  private namesItsSheet(
    id: string,
    via: CrosswalkPart["via"],
    rebrickable: string | null,
    bricklink: string | null,
  ): boolean {
    if (!this.inputs.stickers.has(id)) return false;
    const bothFromItsKeywords =
      via.rebrickable === LDRAW_KEYWORD_VIA && via.bricklink === LDRAW_KEYWORD_VIA;
    const onlyBrickLinksSheet =
      rebrickable === null && bricklink !== null && BRICKLINK_STICKER_SHEET.test(bricklink);
    return bothFromItsKeywords || onlyBrickLinksSheet;
  }

  private components(id: string, rebrickable: string | null): Pick<CrosswalkPart, "components"> {
    const facts = this.inputs.ldrawParts.get(id);
    if (rebrickable !== null || !expandsToComponents(facts)) return {};
    const components = facts?.components ?? [];
    if (components.length === 0) return {};
    if (components.some((component) => this.isPieceOfPart(component.id))) return {};
    return {
      components: components.map(({ id: part, color }) => ({
        part: LDRAW_NAMESPACE + part,
        color,
      })),
    };
  }
}

function colorIds(color: ApiColor, system: string): number[] {
  return (color.external_ids[system]?.ext_ids ?? []).filter(
    (id): id is number => typeof id === "number",
  );
}

function deriveColors(inputs: CrosswalkInputs): Record<string, CrosswalkColor> {
  const byLdraw = new Map<number, ApiColor[]>();
  for (const color of inputs.apiColors) {
    if (REBRICKABLE_PLACEHOLDER_COLORS.has(color.id)) continue;
    for (const code of colorIds(color, "LDraw")) pushTo(byLdraw, code, color);
  }
  const colors: Record<string, CrosswalkColor> = {};
  for (const { code, name } of inputs.ldrawColors) {
    const matches = byLdraw.get(code) ?? [];
    const only = matches.length === 1 ? matches[0] : undefined;
    const bricklink = only ? sortedUnique(colorIds(only, BRICKLINK_KEYWORD)) : [];
    colors[String(code)] = {
      name,
      rebrickable: only?.id ?? null,
      bricklink: bricklink.length === 1 ? (bricklink[0] ?? null) : null,
      ...(matches.length > 1 ? { rebrickableAlternatives: matches.map((m) => m.id) } : {}),
      ...(bricklink.length > 1 ? { bricklinkAlternatives: bricklink } : {}),
    };
  }
  return colors;
}

type LdrawFileKind = "canonical" | "alias" | "obsolete" | "physical-colour";

const FILE_KIND_PREFIXES: ReadonlyArray<readonly [string, LdrawFileKind]> = [
  ["=", "alias"],
  ["~", "obsolete"],
  ["_", "physical-colour"],
];

function fileKind(facts: LdrawPartFacts | undefined): LdrawFileKind {
  const title = facts?.title ?? "";
  return FILE_KIND_PREFIXES.find(([prefix]) => title.startsWith(prefix))?.[1] ?? "canonical";
}

export function canonicalTarget(
  id: string,
  ldrawParts: ReadonlyMap<string, LdrawPartFacts>,
): string {
  const seen = new Set([id]);
  let current = id;
  for (
    let target = movedTarget(ldrawParts.get(current));
    target !== undefined && !seen.has(target);
    target = movedTarget(ldrawParts.get(current))
  ) {
    seen.add(target);
    current = target;
  }
  return current;
}

interface ReverseParts {
  readonly candidates: Record<string, string[]>;
  readonly variants: Record<string, string[]>;
}

function reverseBrickLinkParts(
  inputs: CrosswalkInputs,
  assemblyIds: AssemblyIdsByPiece,
): ReverseParts {
  const reverse = new Map<string, Set<string>>();
  const add = (bricklink: string, ldraw: string): void => {
    const target = canonicalTarget(ldraw, inputs.ldrawParts);
    const set = reverse.get(bricklink) ?? new Set<string>();
    set.add(target);
    reverse.set(bricklink, set);
  };
  for (const part of inputs.apiParts) {
    for (const ldraw of part.l.filter(isLdrawFileName)) {
      if (namesAssemblyOf(assemblyIds, ldraw, "rebrickable", part.r)) continue;
      for (const bricklink of part.b) {
        if (!namesAssemblyOf(assemblyIds, ldraw, "bricklink", bricklink)) add(bricklink, ldraw);
      }
    }
  }
  for (const [ldraw, facts] of inputs.ldrawParts) {
    for (const bricklink of keywordIds(facts, BRICKLINK_KEYWORD)) {
      if (!namesAssemblyOf(assemblyIds, ldraw, "bricklink", bricklink)) add(bricklink, ldraw);
    }
  }
  const candidates: Record<string, string[]> = {};
  const variants: Record<string, string[]> = {};
  for (const bricklink of sortedUnique(reverse.keys())) {
    const ids = sortedUnique(reverse.get(bricklink) ?? []);
    const canonical = ids.filter((id) => fileKind(inputs.ldrawParts.get(id)) === "canonical");
    const others = ids.filter((id) => !canonical.includes(id));
    const chosen = canonical.length > 0 ? canonical : others;
    candidates[bricklink] = chosen.map((id) => LDRAW_NAMESPACE + id);
    if (canonical.length > 0 && others.length > 0) {
      variants[bricklink] = others.map((id) => LDRAW_NAMESPACE + id);
    }
  }
  return { candidates, variants };
}

function otherPieces(
  components: ReadonlyArray<LdrawComponent>,
  piece: string,
): CrosswalkAssembly["with"] {
  const counted = new Map<string, CrosswalkAssembly["with"][number]>();
  for (const { id, color } of components) {
    if (id === piece) continue;
    const key = `${id}\u0000${color}`;
    const part = LDRAW_NAMESPACE + id;
    counted.set(key, { part, color, quantity: (counted.get(key)?.quantity ?? 0) + 1 });
  }
  return [...counted.values()];
}

function withAssemblies(
  parts: Readonly<Record<string, CrosswalkPart>>,
  inputs: CrosswalkInputs,
): Record<string, CrosswalkPart> {
  const assembledAs = new Map<string, CrosswalkAssembly[]>();
  for (const assembly of sortedUnique(inputs.ldrawParts.keys())) {
    const facts = inputs.ldrawParts.get(assembly);
    const whole = parts[LDRAW_NAMESPACE + assembly];
    if (!facts || !whole || fileKind(facts) !== "canonical" || facts.components.length < 2) {
      continue;
    }
    const components = facts.components.map(({ id, color }) => ({
      id: canonicalTarget(id, inputs.ldrawParts),
      color,
    }));
    const recognisable = components.every(
      ({ id }) => !inputs.stickers.has(id) && parts[LDRAW_NAMESPACE + id]?.pieceOfPart !== true,
    );
    if (!recognisable) continue;
    for (const { id: piece, color } of components) {
      const own = parts[LDRAW_NAMESPACE + piece] ?? UNMAPPED_PART;
      const soldOnlyWhole = SHOPS.some((shop) => whole[shop] !== null && own[shop] === null);
      const drawnOnce = components.filter(({ id }) => id === piece).length === 1;
      if (!soldOnlyWhole || !drawnOnce || color !== LDRAW_MAIN_COLOUR || piece === assembly) {
        continue;
      }
      pushTo(assembledAs, piece, {
        assembly: LDRAW_NAMESPACE + assembly,
        with: otherPieces(components, piece),
      });
    }
  }
  const completed = { ...parts };
  for (const [piece, assemblies] of assembledAs) {
    const id = LDRAW_NAMESPACE + piece;
    completed[id] = { ...(parts[id] ?? UNMAPPED_PART), assembledAs: assemblies };
  }
  return Object.fromEntries(
    sortedUnique(Object.keys(completed)).flatMap((id) => {
      const part = completed[id];
      return part === undefined ? [] : [[id, part] as const];
    }),
  );
}

function reverseBrickLinkColors(colors: Record<string, CrosswalkColor>): Record<string, number[]> {
  const reverse = new Map<number, number[]>();
  for (const [code, color] of Object.entries(colors)) {
    if (color.bricklink !== null) pushTo(reverse, color.bricklink, Number(code));
  }
  return Object.fromEntries(
    sortedUnique(reverse.keys()).map((bricklink) => [
      String(bricklink),
      sortedUnique(reverse.get(bricklink) ?? []),
    ]),
  );
}

function sheetColor(
  parts: ReadonlyArray<CrosswalkPart>,
  inputs: CrosswalkInputs,
): CrosswalkSheetColor | null {
  const sheets = new Set(
    parts.flatMap((part) =>
      part.stickerSheet === true && part.rebrickable !== null ? [part.rebrickable] : [],
    ),
  );
  const lines = new Map<number, number>();
  for (const sheet of sheets) {
    for (const [color, count] of inputs.inventoryColors.get(sheet) ?? []) {
      lines.set(color, (lines.get(color) ?? 0) + count);
    }
  }
  const [mostListed] = [...lines].toSorted(([a, many], [b, more]) => more - many || a - b);
  if (mostListed === undefined) return null;
  const [rebrickable] = mostListed;
  const color = inputs.apiColors.find((candidate) => candidate.id === rebrickable);
  const bricklink = color ? sortedUnique(colorIds(color, BRICKLINK_KEYWORD)) : [];
  return { rebrickable, bricklink: bricklink.length === 1 ? (bricklink[0] ?? null) : null };
}

export function deriveCrosswalk(
  pinned: CrosswalkInputs,
  sources: Readonly<Record<string, CrosswalkSourcePin>>,
): CrosswalkFile {
  const inputs = withSheetIdsOnStickers(pinned);
  const assemblyIds = assemblyIdsByPiece(inputs);
  const resolver = new PartResolver(inputs, assemblyIds);
  const ldrawIds = [
    ...inputs.ldrawParts.keys(),
    ...inputs.apiParts.flatMap((part) => part.l.filter(isLdrawFileName)),
  ];
  const resolved = Object.fromEntries(
    sortedUnique(ldrawIds).flatMap((id) => {
      const part = resolver.resolve(id);
      const listed =
        part.rebrickable !== null ||
        part.bricklink !== null ||
        part.components !== undefined ||
        part.rebrickableAlternatives !== undefined ||
        part.rejectedAssemblyIds !== undefined ||
        part.notSoldAlone !== undefined ||
        part.pieceOfPart !== undefined;
      return listed ? [[LDRAW_NAMESPACE + id, part] as const] : [];
    }),
  );
  const parts = withAssemblies(resolved, inputs);
  const colors = deriveColors(inputs);
  const reverse = reverseBrickLinkParts(inputs, assemblyIds);
  const stickerSheetColor = sheetColor(Object.values(parts), inputs);
  const sheets = Object.values(parts).filter((part) => part.stickerSheet === true).length;
  if (
    sheets > 0 &&
    (stickerSheetColor === null ||
      stickerSheetColor.rebrickable === null ||
      stickerSheetColor.bricklink === null)
  ) {
    throw new Error(
      `${sheets} parts are marked as sticker sheets, but the pinned inventories give no sheet colour for ${stickerSheetColor === null ? "either catalog" : stickerSheetColor.rebrickable === null ? "Rebrickable" : "BrickLink"}`,
    );
  }
  return {
    format: CROSSWALK_FORMAT,
    sources,
    parts,
    colors,
    bricklinkParts: reverse.candidates,
    bricklinkPartVariants: reverse.variants,
    bricklinkColors: reverseBrickLinkColors(colors),
    ...(stickerSheetColor ? { stickerSheetColor } : {}),
  };
}
