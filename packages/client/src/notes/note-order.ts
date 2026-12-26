import type { LayerTable } from "@brr/domain";

export function bottomLayerFirst<T>(
  notes: ReadonlyArray<T>,
  layerOf: (note: T) => number,
  table: Pick<LayerTable, "layers">,
): ReadonlyArray<T> {
  const position = new Map(table.layers.map((layer, index) => [layer.id, index]));
  return notes.toSorted(
    (a, b) => (position.get(layerOf(a)) ?? 0) - (position.get(layerOf(b)) ?? 0),
  );
}
