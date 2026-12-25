import {
  keepModelConnectors,
  stageStudSolids,
  type LayoutKernel,
  type ModelJobResult,
} from "../layout-kernel.ts";
import type { ConnectorTable } from "./connector-table.ts";
import type { ModelConnectors } from "./model-connectors.ts";
import type { PartInstances } from "./submodel-frames.ts";
import { ConnectorLines } from "./connector-lines.ts";

export const SOLID_FLOATS = 6;
const STUD_WORDS = 8;

type StuddedPart = { readonly studPrimitiveIndex: Uint8Array; readonly studMatrices: Float32Array };

export interface StudSources {
  readonly instances: PartInstances;
  readonly parts: ReadonlyArray<StuddedPart | undefined>;
  readonly tables: ReadonlyArray<ConnectorTable | null>;
  readonly primitiveBoxes: ReadonlyArray<Float64Array>;
  readonly model: ModelConnectors;
  readonly prebuilt?: ModelJobResult | undefined;
  readonly kernel?: LayoutKernel | null;
}

export class StudSolids {
  private connectorLines: ConnectorLines | null = null;
  private constructor(
    readonly model: ModelConnectors,
    readonly count: number,
    readonly instance: Int32Array,
    readonly solid: Int32Array,
    readonly axis: Int8Array,
    readonly lineStart: Int32Array,
    readonly lineConnector: Int32Array,
  ) {}

  get lines(): ConnectorLines {
    this.connectorLines ??= ConnectorLines.of(this.model);
    return this.connectorLines;
  }

  static of(sources: StudSources): StudSolids {
    const { model } = sources;
    const { prebuilt } = sources;
    let out: ArrayLike<number>;
    if (prebuilt) {
      out = Int32Array.from(prebuilt.out);
    } else {
      const kernel = sources.kernel ?? null;
      if (kernel === null) throw new Error("stud solids need the layout module");
      keepModelConnectors(kernel, model, sources.instances);
      stageStudSolids(kernel, sources);
      out = kernel.modelResult();
    }
    const count = out[0] ?? 0;
    const lines = out[1] ?? 0;
    const instance = new Int32Array(count);
    const solid = new Int32Array(count * SOLID_FLOATS);
    const axis = new Int8Array(count);
    let at = 2;
    for (let s = 0; s < count; s++, at += STUD_WORDS) {
      instance[s] = out[at] ?? 0;
      for (let k = 0; k < SOLID_FLOATS; k++) solid[s * SOLID_FLOATS + k] = out[at + 1 + k] ?? 0;
      axis[s] = out[at + 7] ?? 0;
    }
    const lineStart = Int32Array.from({ length: count + 1 }, (_, i) => out[at + i] ?? 0);
    at += count + 1;
    const lineConnector = Int32Array.from({ length: lines }, (_, i) => out[at + i] ?? 0);
    return new StudSolids(model, count, instance, solid, axis, lineStart, lineConnector);
  }
}
