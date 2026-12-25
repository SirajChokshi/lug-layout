export const RAIL_REASON = {
  offRails: "brick-rolling:off-rails",
  seatByClick: "brick-rolling:seat-by-click",
  cutsTrain: "brick-rolling:cuts-train",
} as const;

export type RailReasonCode = (typeof RAIL_REASON)[keyof typeof RAIL_REASON];

export const RAIL_REMEDY = {
  ontoRails: "brick-rolling:onto-rails",
  layTrack: "brick-rolling:lay-track",
} as const;
