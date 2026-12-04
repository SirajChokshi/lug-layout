import type { IPartBundleLoader, PartBundle } from "@brr/catalog";
import {
  heldPieces,
  latticeFrame,
  modelTrackEnds,
  type TrackInstances,
} from "../connect/model-track-ends.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import type { TrackDrawing } from "./track-drawing.ts";

export async function usersTrackInstances(
  loader: IPartBundleLoader,
  bundle: PartBundle,
  name: string,
  text: string,
): Promise<TrackInstances> {
  const imported = await new InThreadModelImporter(loader, servedConnectors(loader)).importText(
    name,
    text,
  );
  const partIndex = Array.from(imported.partIndex.subarray(0, imported.instanceCount), (part) => {
    const id = imported.partIds[part];
    const index = bundle.parts.findIndex((candidate) => candidate.id === id);
    if (index < 0) throw new Error(`${id} is not a bundle part`);
    return index;
  });
  return { count: imported.instanceCount, partIndex, matrices: imported.partTransforms };
}

export function usersTrackLaid(
  layout: TrackDrawing,
  bundle: PartBundle,
  instances: TrackInstances,
): number {
  const track = modelTrackEnds(instances, bundle.parts, bundle.trackCatalog);
  const frame = latticeFrame(0, 0, 0);
  if (!frame) throw new Error("the origin is a lattice frame");
  const pieces = heldPieces(track, frame, 0);
  for (const piece of pieces) {
    layout.applyTrack(
      layout.arrangementChange(layout.arrangementOfPiece(piece.catalogIndex), piece.placement, 0),
    );
  }
  return pieces.length;
}
