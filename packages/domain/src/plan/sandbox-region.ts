import { CHUNK_LDU, mmFromLdu } from "@brr/math";
import type { PlanRegion } from "./plan-region.ts";
import type { PlanRuleId } from "./plan-rules.ts";

const INT32_SPAN_LDU = 2 ** 32;
const SANDBOX_ORIGIN_CHUNK = -Math.ceil(2 ** 31 / CHUNK_LDU);
const SANDBOX_SPAN_MM = Math.ceil(mmFromLdu(INT32_SPAN_LDU + 2 * CHUNK_LDU));

export const SANDBOX_REGION: PlanRegion = {
  id: "sandbox",
  name: "sandbox",
  originChunkX: SANDBOX_ORIGIN_CHUNK,
  originChunkZ: SANDBOX_ORIGIN_CHUNK,
  footprint: {
    roomWidthMm: SANDBOX_SPAN_MM,
    roomDepthMm: SANDBOX_SPAN_MM,
    rooms: [],
    obstacles: [],
    aisles: [],
    tables: [],
  },
  maxOverhangMm: 0,
  maxReachMm: 0,
};

export const WORLD_ORIGIN_REGION: PlanRegion = {
  ...SANDBOX_REGION,
  originChunkX: 0,
  originChunkZ: 0,
};

export const LAYOUT_RULES: ReadonlySet<PlanRuleId> = new Set<PlanRuleId>([
  "unsupported",
  "clearance",
  "overlap",
  "roadJoin",
  "crossingParts",
  "trackOpenEnd",
  "trackJoin",
  "trackUnverified",
  "trackUnidentified",
  "trackReversing",
]);
