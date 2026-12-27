const HEADER_FLOATS = 2;
const MATRIX_FLOATS = 12;
const CONNECTOR_FLOATS = 9;
const TEMPLATE_FLOATS = CONNECTOR_FLOATS - 1;

export interface PackedSlanted {
  readonly instances: number;
  readonly connectors: number;
  readonly matrices: Float64Array | null;
  readonly templates: Float64Array;
  readonly starts: Uint32Array;
  readonly parts: Int32Array;
}

export interface SlantedSource {
  readonly packed: PackedSlanted;
  readonly registeredMatrices: () => Float64Array | undefined;
}

export function slantedSourceLength({ packed }: SlantedSource): number {
  return HEADER_FLOATS + packed.instances * MATRIX_FLOATS + packed.connectors * CONNECTOR_FLOATS;
}

export function writeSlantedSource(
  { packed, registeredMatrices }: SlantedSource,
  out: Float64Array,
): void {
  const matrixFloats = packed.instances * MATRIX_FLOATS;
  const matrices = packed.matrices ?? registeredMatrices();
  if (matrices === undefined || matrices.length < matrixFloats)
    throw new RangeError("slanted connectors need the model's part matrices");
  out[0] = packed.instances;
  out[1] = packed.connectors;
  out.set(matrices.subarray(0, matrixFloats), HEADER_FLOATS);
  let at = HEADER_FLOATS + matrixFloats;
  for (let i = 0; i < packed.instances; i++) {
    const part = packed.parts[i] ?? -1;
    if (part < 0) continue;
    const start = packed.starts[part] ?? 0;
    const end = packed.starts[part + 1] ?? start;
    for (let c = start; c < end; c++, at += CONNECTOR_FLOATS) {
      out[at] = i;
      const from = c * TEMPLATE_FLOATS;
      for (let k = 0; k < TEMPLATE_FLOATS; k++) out[at + 1 + k] = packed.templates[from + k] ?? 0;
    }
  }
}
