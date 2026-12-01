import table from "./wire-constants.json" with { type: "json" };

type ReadonlyTable<T> = { readonly [K in keyof T]: ReadonlyTable<T[K]> };

export const COMPILER_WIRE: ReadonlyTable<typeof table> = table;

export type FaceSegmentField = keyof typeof table.faceSegment;
export type CompilerBlobName = keyof typeof table.blob;
