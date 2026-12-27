import { LayerTable, type NoteBody } from "@brr/domain";
import type {
  BlueBrickIdMapping,
  BlueBrickLayout,
  BlueBrickNoteIssue,
  BlueBrickNotes,
  BlueBrickPlan,
} from "@brr/import";
import { STUD_LDU } from "@brr/math";
import type { BlueBrickBrickRef, BlueBrickRelayIssue } from "@brr/schema/bluebrick";
import type { Decoded } from "@brr/schema/decode";
import { LAYER_ID_MAX, type LayerRecordV2, type LeftOutPieceV2 } from "@brr/schema/world";
import { BLANK_LEFT_OUT_NAME, leftOutRecord } from "./layout-reasons.ts";
import type { Placeable } from "./placeable.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const studs = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export type BlueBrickOmission =
  | { readonly kind: "unmapped"; readonly entry: number }
  | { readonly kind: "colorNotOffered"; readonly entry: number; readonly colorName: string }
  | { readonly kind: "refused"; readonly entry: number; readonly reason: string }
  | { readonly kind: "notQuarterTurn"; readonly entry: number };

export type BlueBrickLeftOut = BlueBrickOmission & { readonly brick: BlueBrickBrickRef };

export interface BlueBrickLayers {
  readonly table: LayerTable;
  readonly ids: ReadonlyArray<number | null>;
}

export function framedPlan({ cells }: Pick<Placeable, "cells">): BlueBrickPlan {
  return [
    cells.cellX0 * STUD_LDU,
    cells.cellZ0 * STUD_LDU,
    (cells.cellX0 + cells.width) * STUD_LDU,
    (cells.cellZ0 + cells.depth) * STUD_LDU,
  ];
}

function freeLayerIds(current: LayerTable): () => number | null {
  const taken = new Set(current.layers.map((layer) => layer.id));
  let highest = current.layers.reduce((most, layer) => Math.max(most, layer.id), -1);
  let lowest = 0;
  return () => {
    if (highest < LAYER_ID_MAX) {
      taken.add(++highest);
      return highest;
    }
    while (taken.has(lowest)) lowest++;
    if (lowest > LAYER_ID_MAX) return null;
    taken.add(lowest);
    return lowest;
  };
}

export function blueBrickLayers(
  current: LayerTable,
  { layers, layerIds }: Pick<BlueBrickNotes, "layers" | "layerIds">,
): Decoded<BlueBrickLayers> {
  const used = new Set(layerIds.filter((id) => id !== null));
  const renumbered = new Map<number, number>();
  const freeId = freeLayerIds(current);
  const added: LayerRecordV2[] = [];
  for (const record of layers) {
    if (!used.has(record.id)) continue;
    const id = freeId();
    if (id === null) {
      const message = `already use every layer id 0-${LAYER_ID_MAX}`;
      return { ok: false, issues: [{ path: "layers", message }] };
    }
    added.push({ ...record, id, name: record.name.trim(), locked: false });
    renumbered.set(record.id, id);
  }
  const table = LayerTable.of([...current.layers, ...added], "layers");
  if (!table.ok) return table;
  const ids = layerIds.map((id) => (id === null ? null : (renumbered.get(id) ?? null)));
  return { ok: true, value: { table: table.value, ids } };
}

export function relayeredNotes(
  { notes, layerIds }: Pick<BlueBrickNotes, "notes" | "layerIds">,
  ids: ReadonlyArray<number | null>,
): ReadonlyArray<NoteBody> {
  const renumbered = new Map<number, number>();
  layerIds.forEach((id, position) => {
    const to = ids[position];
    if (id !== null && to !== null && to !== undefined) renumbered.set(id, to);
  });
  return notes.map(({ index: _index, ...note }) => {
    const layer = renumbered.get(note.layer);
    if (layer === undefined) throw new Error(`note layer ${note.layer} has no new layer`);
    return { ...note, layer };
  });
}

export function brickKey({ layer, brick }: BlueBrickBrickRef): string {
  return `${layer}/${brick}`;
}

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

export function blueBrickTooFar(drawnAs: string): string {
  return `${drawnAs} is drawn too far out to place`;
}

function unmappedReason(entry: BlueBrickIdMapping): string | null {
  const { outcome } = entry;
  switch (outcome.kind) {
    case "part":
    case "model":
      return null;
    case "notInLibrary":
      return "not in the LDraw library";
    case "component":
      return "an assembly of several parts";
    case "ambiguous":
      return "matches more than one part";
    case "noModel":
      return "no OMR model for this set";
    case "notAPart":
      return "not a part";
    case "unknownColor":
      return `colour ${outcome.color} isn't an LDraw colour`;
    case "table":
      return "a table, and the map gives no height";
    default: {
      const unhandled: never = outcome;
      throw new Error(`unhandled outcome ${String(unhandled)}`);
    }
  }
}

function leftOutReason(item: BlueBrickOmission, entry: BlueBrickIdMapping): string | null {
  switch (item.kind) {
    case "unmapped":
      return unmappedReason(entry);
    case "colorNotOffered":
      return `colour not offered (${item.colorName})`;
    case "refused":
      return item.reason;
    case "notQuarterTurn":
      return "not at a quarter turn";
    default: {
      const unhandled: never = item;
      throw new Error(`unhandled left-out ${String(unhandled)}`);
    }
  }
}

function entryName(entry: BlueBrickIdMapping): string {
  return entry.id.trim() === "" ? BLANK_LEFT_OUT_NAME : entry.id;
}

function leftOutText(
  mapping: ReadonlyArray<BlueBrickIdMapping>,
  leftOut: ReadonlyArray<BlueBrickLeftOut>,
): string | null {
  const counted = new Map<string, number>();
  for (const item of leftOut) {
    const entry = mapping[item.entry];
    const reason = entry ? leftOutReason(item, entry) : null;
    if (!entry || reason === null) continue;
    const key = `${entryName(entry)}\u0000${reason}`;
    counted.set(key, (counted.get(key) ?? 0) + 1);
  }
  if (counted.size === 0) return null;
  const items = [...counted].map(([key, count]) => {
    const [id = "", reason = ""] = key.split("\u0000");
    return `${id} (${integer.format(count)}): ${reason}`;
  });
  return `Left out: ${items.join("; ")}.`;
}

function trackText(issues: ReadonlyArray<BlueBrickRelayIssue>): ReadonlyArray<string> {
  const unpaired = issues.filter(({ kind }) => kind === "unpaired" || kind === "ambiguous").length;
  const gaps = issues.flatMap((issue) => (issue.kind === "notClosing" ? [issue.gapStuds] : []));
  const widest = gaps.reduce((most, gap) => Math.max(most, gap), Number.NEGATIVE_INFINITY);
  const raised = issues.filter(({ kind }) => kind === "altitude").length;
  return [
    ...(unpaired > 0
      ? [`${plural(unpaired, "track link", "track links")} couldn't be paired.`]
      : []),
    ...(gaps.length > 0
      ? [
          `${plural(gaps.length, "track loop doesn't", "track loops don't")} close exactly, by up to ${studs.format(widest)} studs.`,
        ]
      : []),
    ...(raised > 0 ? [`${plural(raised, "raised piece", "raised pieces")} laid flat.`] : []),
  ];
}

function notesText(
  issues: ReadonlyArray<BlueBrickNoteIssue>,
  unattached: number,
): ReadonlyArray<string> {
  const count = (kind: BlueBrickNoteIssue["kind"]) =>
    issues.filter((issue) => issue.kind === kind).length;
  const notKept = [
    [count("skippedLayer"), "layer of a type we can't read", "layers of a type we can't read"],
    [count("gridLayer"), "grid layer", "grid layers"],
    [count("renamedLayer"), "layer name that was too long", "layer names that were too long"],
    [count("circularRuler"), "circular ruler", "circular rulers"],
    [count("unknownColor"), "note in a colour we can't read", "notes in a colour we can't read"],
    [count("refused"), "note that didn't fit", "notes that didn't fit"],
  ] as const;
  const details = issues.flatMap((issue) =>
    issue.kind === "eventField"
      ? [`the map's ${issue.field === "startDate" ? "date" : issue.field}`]
      : [],
  );
  const kept = [
    ...notKept.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many)),
    ...details,
  ];
  return [
    ...(kept.length > 0 ? [`Not kept: ${kept.join(", ")}.`] : []),
    ...(unattached > 0
      ? [
          `${plural(unattached, "ruler end", "ruler ends")} left where drawn: the part ${unattached === 1 ? "it was" : "they were"} attached to wasn't placed.`,
        ]
      : []),
  ];
}

export function blueBrickLeftOutPieces(
  fileName: string,
  { mapping, sites }: Pick<BlueBrickLayout, "mapping" | "sites">,
  leftOut: ReadonlyArray<BlueBrickLeftOut>,
): ReadonlyArray<LeftOutPieceV2> {
  const siteOf = new Map(sites.map((site) => [brickKey(site.brick), site]));
  return leftOut.flatMap((item): LeftOutPieceV2[] => {
    const entry = mapping[item.entry];
    const reason = entry ? leftOutReason(item, entry) : null;
    if (!entry || reason === null) return [];
    const site = siteOf.get(brickKey(item.brick));
    if (!site) throw new Error(`BlueBrick brick ${brickKey(item.brick)} has no site`);
    return [leftOutRecord(fileName, entryName(entry), reason, site)];
  });
}

export function blueBrickReport(
  layout: Pick<BlueBrickLayout, "mapping" | "trackIssues" | "notes">,
  leftOut: ReadonlyArray<BlueBrickLeftOut>,
  partIssues: ReadonlyArray<BlueBrickRelayIssue>,
  unattached: number,
): string | null {
  const sentences = [
    leftOutText(layout.mapping, leftOut),
    ...trackText([...layout.trackIssues, ...partIssues]),
    ...notesText(layout.notes.issues, unattached),
  ].filter((sentence): sentence is string => sentence !== null);
  return sentences.length === 0 ? null : sentences.join(" ");
}
