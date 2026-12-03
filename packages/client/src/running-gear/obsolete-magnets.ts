import type { PartModel, PartShapeAsset } from "@brr/catalog";

const LDRAW_PART = /^ldraw:(?<number>.+)$/u;
const SOURCE_PART = /(?:^|\/)(?<number>[^/]+)\.dat$/iu;

function sourceNumber(source: string): string | undefined {
  return SOURCE_PART.exec(source)?.groups?.["number"]?.toLowerCase();
}

export function obsoleteMagnets(
  model: Pick<PartModel, "vehicles" | "partIndex">,
  bundle: { readonly parts: ReadonlyArray<Pick<PartShapeAsset, "id">> },
): ReadonlyArray<ReadonlyArray<string>> {
  return model.vehicles.map((vehicle) => {
    const placed = new Set<string>();
    for (const coupler of [vehicle.frontCoupler, vehicle.rearCoupler]) {
      if (!coupler) continue;
      const part = bundle.parts[model.partIndex[coupler.instance] ?? bundle.parts.length];
      const number = LDRAW_PART.exec(part?.id ?? "")?.groups?.["number"];
      if (number === undefined) continue;
      const own = number.toLowerCase();
      if (coupler.obsoleteSources.some((source) => sourceNumber(source) === own)) {
        placed.add(number);
      }
    }
    return [...placed];
  });
}
