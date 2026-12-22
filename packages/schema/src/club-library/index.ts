import * as v from "valibot";

export const CLUB_LIBRARY_VERSION = 1;

const Sha256 = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/u));

export const ClubEntry = v.strictObject({
  path: v.pipe(v.string(), v.minLength(1)),
  kind: v.picklist(["model", "kit"]),
  sha256: Sha256,
  earlier: v.array(Sha256),
  updated: v.boolean(),
});
export type ClubEntry = v.InferOutput<typeof ClubEntry>;

export const ClubLibraryRecord = v.strictObject({
  version: v.literal(CLUB_LIBRARY_VERSION),
  folder: v.string(),
  entries: v.array(ClubEntry),
  files: v.array(v.strictObject({ path: v.string(), sha256: Sha256 })),
});
export type ClubLibraryRecord = v.InferOutput<typeof ClubLibraryRecord>;
