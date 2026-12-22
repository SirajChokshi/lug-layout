import donors from "../../../../crates/brick-compile-cli/flexible-donors.json" with { type: "json" };
import wire from "../../../../crates/brick-compile-wasm/constants.json" with { type: "json" };
import brickConnect from "../../../../crates/brick-connect/constants.json" with { type: "json" };
import brickMath from "../../../../crates/brick-math/constants.json" with { type: "json" };

type ReadonlyTable<T> = { readonly [K in keyof T]: ReadonlyTable<T[K]> };

const table = { ...brickMath, ...brickConnect, ...wire };

export const COMPILER_WIRE: ReadonlyTable<typeof table> = table;

export const FLEXIBLE_DONORS = {
  donors: donors.donors.map(({ donor, part, placement, donorY }) => ({
    donor,
    part,
    placement: [...placement],
    donorY: [...donorY],
  })),
  fallbackPrimitives: [...donors.fallbackPrimitives],
  privateDonorPrefixes: [...donors.privateDonorPrefixes],
};
