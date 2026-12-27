import type { PartAsset, PartModel } from "@brr/catalog";
import type { MergedParts } from "../edit/merged-parts.ts";
import { instanceBoxes, instanceCorners, vehicleTop } from "../running-gear/instance-boxes.ts";
import { obsoleteMagnets } from "../running-gear/obsolete-magnets.ts";
import type { GearModelSource } from "../running-gear/running-gear-editor.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";

export type RollingStockModel = Omit<PartModel, "studCover">;

export interface PlayModel {
  readonly name: string;
  readonly label: string;
  readonly model: RollingStockModel;
  readonly colorIndex: Uint16Array;
  readonly gear: GearModelSource;
  readonly vehicleTops: Float64Array;
  readonly catalog?: boolean;
  readonly catalogWarning?: string;
}

export interface RollingStockIdentity {
  readonly name: string;
  readonly label: string;
  readonly sha256: string;
  readonly catalog?: boolean;
  readonly catalogWarning?: string;
}

export function playModel(
  identity: RollingStockIdentity,
  model: RollingStockModel,
  modelBundle: { readonly parts: ReadonlyArray<PartAsset> },
  palette: MergedParts,
  colors: ColorTable,
  studBoxes: ReadonlyArray<Float64Array>,
): PlayModel {
  const remapped = palette.remap(model, modelBundle.parts);
  const colorIndex = new Uint16Array(model.instanceCount);
  for (let i = 0; i < model.instanceCount; i++) {
    colorIndex[i] = colors.indexOfCode(model.ldrawColor[i] ?? 0);
  }
  const studded = instanceBoxes(model, modelBundle, studBoxes);
  return {
    name: identity.name,
    label: identity.label,
    catalog: identity.catalog === true,
    ...(identity.catalogWarning !== undefined ? { catalogWarning: identity.catalogWarning } : {}),
    model: remapped,
    colorIndex,
    vehicleTops: Float64Array.from(model.vehicles, (vehicle) => vehicleTop(studded, vehicle)),
    gear: {
      name: identity.name,
      label: identity.label,
      sha256: identity.sha256,
      vehicles: model.vehicles,
      instanceBoxes: instanceBoxes(model, modelBundle),
      instanceCorners: instanceCorners(model, modelBundle, studBoxes),
      obsoleteMagnets: obsoleteMagnets(model, modelBundle),
    },
  };
}
