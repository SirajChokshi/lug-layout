export const STUDIO_REASON = {
  empty: "brick-studio:empty",
  incomplete: "brick-studio:incomplete",
  ldrawText: "brick-studio:ldraw-text",
  notStudio: "brick-studio:not-studio",
  damaged: "brick-studio:damaged",
  zip64: "brick-studio:zip64",
  encrypted: "brick-studio:encrypted",
  noModel: "brick-studio:no-model",
} as const;

export type StudioReasonCode = (typeof STUDIO_REASON)[keyof typeof STUDIO_REASON];

export const STUDIO_REMEDY = {
  resave: "brick-studio:resave",
  importAsLdraw: "brick-studio:import-as-ldraw",
} as const;
