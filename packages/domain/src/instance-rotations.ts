const rotations = new WeakMap<object, Float64Array>();
const NONE = new Float64Array(0);

interface ModelLineage {
  readonly trackHeading?: object;
}

function lineage(model: ModelLineage): object {
  return model.trackHeading ?? model;
}

export function withInstanceRotations<T extends ModelLineage>(model: T, matrices: Float64Array): T {
  rotations.set(lineage(model), matrices);
  return model;
}

export function instanceRotations(model: ModelLineage): Float64Array {
  return rotations.get(lineage(model)) ?? NONE;
}
