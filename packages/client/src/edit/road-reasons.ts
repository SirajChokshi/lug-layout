export const ROAD_REASON = {
  overlap: "brick-roads:overlap",
} as const;

export type RoadReasonCode = (typeof ROAD_REASON)[keyof typeof ROAD_REASON];
