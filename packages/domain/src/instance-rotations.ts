const rotations = new WeakMap<object, Float64Array>();
const NONE = new Float64Array(0);

type ModelLineage = object;

function lineage(model: ModelLineage): object {
  const heading = (model as { readonly trackHeading?: object }).trackHeading;
  return heading ?? model;
}

export function withInstanceRotations<T extends ModelLineage>(model: T, matrices: Float64Array): T {
  rotations.set(lineage(model), matrices);
  return model;
}

export function instanceRotations(model: ModelLineage): Float64Array {
  return rotations.get(lineage(model)) ?? NONE;
}
