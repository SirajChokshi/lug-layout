import type { BricklinkPartCandidates } from "@brr/catalog";
import type { StudioArchive } from "@brr/schema/bundle";

export interface BricklinkToLdraw {
  ldrawCandidates(bricklinkId: string): ReadonlyArray<string>;
}

export interface LdrawPartExists {
  isLdrawPart(reference: string): Promise<boolean>;
}

export type StudioPartOutcome =
  | { readonly kind: "kept" }
  | { readonly kind: "bricklinkCrosswalk"; readonly ldraw: string }
  | { readonly kind: "crosswalkTargetMissing"; readonly ldraw: string }
  | { readonly kind: "ambiguous"; readonly candidates: ReadonlyArray<string> }
  | { readonly kind: "custom" };

export type BricklinkIdSource = "studioMetadata" | "fileName";

export interface StudioPart {
  readonly studio: string;
  readonly bricklinkId: string;
  readonly bricklinkIdSource: BricklinkIdSource;
  readonly instances: number;
  readonly outcome: StudioPartOutcome;
}

export interface StudioColor {
  readonly code: number;
  readonly instances: number;
}

export interface StudioMapping {
  readonly ldraw: string;
  readonly parts: ReadonlyArray<StudioPart>;
  readonly unknownColors: ReadonlyArray<StudioColor>;
}

const LDRAW_NAMESPACE = "ldraw:";
const SUBFILE_REFERENCE_TOKEN = 14;
const PART_EXTENSION = ".dat";
const STUDIO_BRICKLINK_PREFIX = "bl_";
const FILE_META = /^0\s+FILE\s+(.+)$/iu;
const SUBFILE = /^\s*1\s+(\S+)(?:\s+\S+){12}\s+(\S.*)$/su;
const WHITESPACE = /\s+/u;

export class BricklinkPartsCrosswalk implements BricklinkToLdraw {
  private readonly candidates = new Map<string, ReadonlyArray<string>>();

  constructor(bricklinkParts: BricklinkPartCandidates) {
    for (const [bricklinkId, ldrawIds] of Object.entries(bricklinkParts)) {
      const key = bricklinkId.toLowerCase();
      const previous = this.candidates.get(key);
      const [only] = ldrawIds;
      if (previous === undefined && only !== undefined && ldrawIds.length === 1) {
        this.candidates.set(key, [withoutNamespace(only)]);
      } else {
        const merged = [...(previous ?? []), ...ldrawIds.map(withoutNamespace)];
        this.candidates.set(key, [...new Set(merged)].toSorted());
      }
    }
  }

  ldrawCandidates(bricklinkId: string): ReadonlyArray<string> {
    return this.candidates.get(bricklinkId.toLowerCase()) ?? [];
  }
}

function withoutNamespace(id: string): string {
  return id.startsWith(LDRAW_NAMESPACE) ? id.slice(LDRAW_NAMESPACE.length) : id;
}

function normalize(reference: string): string {
  return reference.trim().replaceAll("\\", "/").toLowerCase();
}

function stem(reference: string): string {
  return reference.endsWith(PART_EXTENSION)
    ? reference.slice(0, -PART_EXTENSION.length)
    : reference;
}

function withExtension(id: string): string {
  return id.endsWith(PART_EXTENSION) ? id : `${id}${PART_EXTENSION}`;
}

function withoutStudioPrefix(reference: string): string {
  return reference.startsWith(STUDIO_BRICKLINK_PREFIX)
    ? reference.slice(STUDIO_BRICKLINK_PREFIX.length)
    : reference;
}

function bricklinkIdOf(
  reference: string,
  bricklinkIds: ReadonlyMap<string, string>,
): { readonly id: string; readonly source: BricklinkIdSource } {
  const recorded = bricklinkIds.get(reference) ?? bricklinkIds.get(withoutStudioPrefix(reference));
  if (recorded !== undefined) return { id: recorded, source: "studioMetadata" };
  return { id: withoutStudioPrefix(stem(reference)), source: "fileName" };
}

function subfileReference(raw: string): string {
  return normalize(WHITESPACE.test(raw) ? raw.split(WHITESPACE).join(" ") : raw);
}

async function decide(
  reference: string,
  bricklinkId: string,
  archive: StudioArchive,
  crosswalk: BricklinkToLdraw,
  exists: LdrawPartExists,
): Promise<StudioPartOutcome> {
  if (archive.customFiles.some((file) => file.name === reference)) return { kind: "custom" };
  const name = stem(reference);
  const candidates = [...new Set(crosswalk.ldrawCandidates(bricklinkId).map(stem))].toSorted();
  if (candidates.length === 0) return { kind: "kept" };
  if (await exists.isLdrawPart(reference)) return { kind: "kept" };
  const [only] = candidates;
  if (candidates.length === 1 && only !== undefined) {
    return only !== name && (await exists.isLdrawPart(withExtension(only)))
      ? { kind: "bricklinkCrosswalk", ldraw: only }
      : { kind: "crosswalkTargetMissing", ldraw: only };
  }
  return { kind: "ambiguous", candidates };
}

export async function mapStudioParts(
  archive: StudioArchive,
  crosswalk: BricklinkToLdraw,
  exists: LdrawPartExists,
  knownColors: ReadonlySet<number>,
): Promise<StudioMapping> {
  const lines = archive.ldraw.split("\n");
  const submodels = new Set<string>();
  for (const line of lines) {
    const name = line.startsWith("1 ") ? undefined : FILE_META.exec(line.trim())?.[1];
    if (name !== undefined) submodels.add(normalize(name));
  }
  const instances = new Map<string, number>();
  const colors = new Map<number, number>();
  for (const line of lines) {
    const match = SUBFILE.exec(line);
    if (match?.[2] === undefined) continue;
    const reference = subfileReference(match[2]);
    if (submodels.has(reference)) continue;
    instances.set(reference, (instances.get(reference) ?? 0) + 1);
    const color = Number(match[1]);
    if (!knownColors.has(color)) colors.set(color, (colors.get(color) ?? 0) + 1);
  }
  const bricklinkIds = new Map(Object.entries(archive.bricklinkIds));
  const parts = await Promise.all(
    [...instances].map(async ([reference, count]): Promise<StudioPart> => {
      const { id: bricklinkId, source } = bricklinkIdOf(reference, bricklinkIds);
      return {
        studio: reference,
        bricklinkId,
        bricklinkIdSource: source,
        instances: count,
        outcome: await decide(reference, bricklinkId, archive, crosswalk, exists),
      };
    }),
  );
  const rewrites = new Map<string, string>();
  for (const part of parts) {
    if (part.outcome.kind === "bricklinkCrosswalk") {
      rewrites.set(part.studio, withExtension(part.outcome.ldraw));
    }
  }
  if (rewrites.size > 0) {
    for (const [index, line] of lines.entries()) {
      const raw = SUBFILE.exec(line)?.[2];
      const target = raw === undefined ? undefined : rewrites.get(subfileReference(raw));
      if (target !== undefined) {
        lines[index] = [
          ...line.trim().split(WHITESPACE).slice(0, SUBFILE_REFERENCE_TOKEN),
          target,
        ].join(" ");
      }
    }
  }
  const ldraw = rewrites.size === 0 ? archive.ldraw : lines.join("\n");
  return {
    ldraw,
    parts: parts.toSorted((a, b) => a.studio.localeCompare(b.studio)),
    unknownColors: [...colors]
      .map(([code, count]) => ({ code, instances: count }))
      .toSorted((a, b) => b.instances - a.instances || a.code - b.code),
  };
}
