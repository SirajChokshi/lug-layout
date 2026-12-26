export const STUDIO_REASON = {
  empty: "brick-studio:empty",
  incomplete: "brick-studio:incomplete",
  ldrawText: "brick-studio:ldraw-text",
  notStudio: "brick-studio:not-studio",
  damaged: "brick-studio:damaged",
  unsupportedZip: "brick-studio:unsupported-zip",
  encrypted: "brick-studio:encrypted",
  noModel: "brick-studio:no-model",
  tooLarge: "brick-studio:too-large",
} as const;

export type StudioReasonCode = (typeof STUDIO_REASON)[keyof typeof STUDIO_REASON];

export const STUDIO_REMEDY = {
  resave: "brick-studio:resave",
  importAsLdraw: "brick-studio:import-as-ldraw",
} as const;
