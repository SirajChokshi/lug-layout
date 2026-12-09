import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { INHERIT_COLOR } from "../ldraw/walk.ts";
import { nativeTrack, rootsOf } from "../track/native-track.ts";
import { planOutline, type BakedOutline } from "./plan-outline.ts";

export interface BakedStudSurface {
  readonly yLdu: number;
  readonly above: BakedOutline;
}

const Point = v.tuple([v.number(), v.number(), v.number()]);
const NativeStudSurfaces = v.array(
  v.object({
    file: v.string(),
    surface: v.optional(
      v.nullable(v.object({ yLdu: v.number(), polygons: v.array(v.array(Point)) })),
    ),
    error: v.optional(v.string()),
  }),
);

export function studSurfaces(
  library: LdrawLibrary,
  files: ReadonlyArray<string>,
  studPrimitives: ReadonlyArray<string>,
): ReadonlyMap<string, BakedStudSurface | null> {
  const rows = decodedOrThrow(
    decode(
      NativeStudSurfaces,
      nativeTrack({ op: "stud-surfaces", roots: rootsOf(library), files, studPrimitives }),
    ),
    "track-geometry stud-surfaces",
  );
  return new Map(
    rows.map(({ file, surface, error }) => {
      if (error !== undefined) throw new Error(error);
      if (!surface) return [file, null];
      const polygons = surface.polygons.map((vertices) => ({ color: INHERIT_COLOR, vertices }));
      return [file, { yLdu: surface.yLdu, above: planOutline(polygons) }];
    }),
  );
}
