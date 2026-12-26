import { LayerTable } from "@brr/domain";
import type { BlueBrickNotes } from "@brr/import";
import type { LayerRecordV2 } from "@brr/schema/world";
import { expect, it } from "vitest";
import { blueBrickLayers, blueBrickReport } from "./bluebrick-import.ts";

function mapLayers(count: number): Pick<BlueBrickNotes, "layers" | "layerIds"> {
  const layers = Array.from({ length: count }, (_, id): LayerRecordV2 => ({
    id,
    name: `Map layer ${id + 1}`,
    kind: id === 0 ? "parts" : "notes",
    visible: id % 2 === 0,
    locked: false,
    opacity: 100 - (id % 3) * 20,
  }));
  return { layers, layerIds: layers.map(({ id }) => id) };
}

it("a map's layers land after the world's own in one pass, each with its name, visibility and opacity, up to the last free layer id", () => {
  const three = blueBrickLayers(LayerTable.defaults, mapLayers(3));
  const many = blueBrickLayers(LayerTable.defaults, mapLayers(20_000));
  const nearlyFull = LayerTable.of(
    mapLayers(65_530).layers.map((layer) => ({ ...layer, id: layer.id === 0 ? 0 : layer.id + 6 })),
    "layers",
  );
  if (!three.ok || !many.ok || !nearlyFull.ok) throw new Error("the layers didn't land");

  expect(three.value.ids).toEqual([2, 3, 4]);
  expect(three.value.table.layers).toEqual([
    ...LayerTable.defaults.layers,
    { id: 2, name: "Map layer 1", kind: "parts", visible: true, locked: false, opacity: 100 },
    { id: 3, name: "Map layer 2", kind: "notes", visible: false, locked: false, opacity: 80 },
    { id: 4, name: "Map layer 3", kind: "notes", visible: true, locked: false, opacity: 60 },
  ]);
  expect(many.value.ids.at(-1)).toBe(20_001);
  expect(many.value.table.layers.at(-1)).toEqual({
    id: 20_001,
    name: "Map layer 20000",
    kind: "notes",
    visible: false,
    locked: false,
    opacity: 80,
  });
  const six = blueBrickLayers(nearlyFull.value, mapLayers(6));
  expect(six.ok && six.value.ids).toEqual([1, 2, 3, 4, 5, 6]);
  expect(blueBrickLayers(nearlyFull.value, mapLayers(7))).toEqual({
    ok: false,
    issues: [{ path: "layers", message: "already use every layer id 0-65535" }],
  });
});

it("the report gives the widest gap of 200,000 track loops that don't close", () => {
  const trackIssues = Array.from({ length: 200_000 }, (_, brick) => ({
    kind: "notClosing" as const,
    from: { layer: 0, brick, connection: 0 },
    to: { layer: 0, brick: brick + 1, connection: 1 },
    gapStuds: (brick % 7) / 4,
  }));

  expect(
    blueBrickReport(
      {
        mapping: [],
        trackIssues,
        notes: { layers: [], layerIds: [], notes: [], event: null, issues: [] },
      },
      [],
      [],
      0,
    ),
  ).toBe("200,000 track loops don't close exactly, by up to 1.5 studs.");
});
