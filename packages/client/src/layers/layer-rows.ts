import type { LayerTable } from "@brr/domain";
import { issueText, type Issue } from "@brr/schema/decode";
import {
  BASE_LAYER_ID,
  LABEL_MAX_LENGTH,
  type LayerKind,
  type LayerRecordV2,
} from "@brr/schema/world";

export const LAYER_NAME_MAX_LENGTH = LABEL_MAX_LENGTH;

export const LAYER_KIND_LABELS: Readonly<Record<LayerKind, string>> = {
  parts: "Parts",
  notes: "Notes",
  plan: "Tables",
};

export type NewLayerKind = Exclude<LayerKind, "plan">;

export const NEW_LAYER_KINDS: ReadonlyArray<NewLayerKind> = ["parts", "notes"];

export interface LayerRow {
  readonly id: number;
  readonly name: string;
  readonly kind: LayerKind;
  readonly kindLabel: string;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly active: boolean;
  readonly position: number;
  readonly onTop: boolean;
  readonly atBottom: boolean;
  readonly permanent: boolean;
}

export function layerRows(table: LayerTable, active: number): ReadonlyArray<LayerRow> {
  const last = table.layers.length - 1;
  return table.layers
    .map((layer: LayerRecordV2, position): LayerRow => ({
      permanent: permanentLayer(table, layer),
      id: layer.id,
      name: layer.name,
      kind: layer.kind,
      kindLabel: LAYER_KIND_LABELS[layer.kind],
      visible: layer.visible,
      locked: layer.locked,
      active: layer.kind === "parts" && layer.id === active,
      position,
      onTop: position === last,
      atBottom: position === 0,
    }))
    .toReversed();
}

function permanentLayer(table: LayerTable, layer: LayerRecordV2): boolean {
  if (layer.id === BASE_LAYER_ID) return true;
  return layer.kind === "notes" && table.layers.filter((row) => row.kind === "notes").length === 1;
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function layersGlance(table: LayerTable): string {
  const { layers } = table;
  const hidden = layers.filter((layer) => !layer.visible).length;
  const locked = layers.filter((layer) => layer.locked).length;
  return [
    counted(layers.length, "layer", "layers"),
    ...(hidden > 0 ? [`${hidden} hidden`] : []),
    ...(locked > 0 ? [`${locked} locked`] : []),
  ].join(" · ");
}

export function newLayerName(table: LayerTable, kind: NewLayerKind): string {
  const label = LAYER_KIND_LABELS[kind];
  const taken = new Set(table.layers.map((layer) => layer.name));
  let number = table.layers.filter((layer) => layer.kind === kind).length + 1;
  while (taken.has(`${label} ${number}`)) number++;
  return `${label} ${number}`;
}

export function layerIssueText(issues: ReadonlyArray<Issue>): string | null {
  return issues.length === 0 ? null : issueText(issues);
}
