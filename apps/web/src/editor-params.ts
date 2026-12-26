import {
  DEFAULT_LOOK_FEATURES,
  LOOK_FEATURES,
  type ChunkTier,
  type GraphicsApi,
  type LookFeature,
  type LookSettings,
} from "@brr/client";

export interface EditorParams {
  readonly showEditState: boolean;
  readonly devReadouts: boolean;
  readonly api: GraphicsApi;
  readonly tier: ChunkTier | null;
  readonly look: LookSettings;
  readonly openingDistanceLdu: number | null;
}

function openingDistance(value: string | null): number | null {
  if (value === null) return null;
  const distance = Number(value);
  if (!Number.isFinite(distance) || distance <= 0) {
    throw new Error(`openingDistance=${value} is not a distance in LDU`);
  }
  return distance;
}

function isLookFeature(name: string): name is LookFeature {
  return LOOK_FEATURES.some((feature) => feature === name);
}

function lookSettings(value: string | null): LookSettings {
  if (value === null) return lookFrom(new Set(DEFAULT_LOOK_FEATURES));
  const enabled = new Set<LookFeature>(LOOK_FEATURES);
  if (value === "all") return lookFrom(enabled);
  if (value === "none") return lookFrom(new Set());
  const entries = value.split(",").filter((entry) => entry !== "");
  const onlyRemovals = entries.every((entry) => entry.startsWith("-"));
  if (!onlyRemovals) enabled.clear();
  for (const entry of entries) {
    const name = entry.startsWith("-") ? entry.slice(1) : entry;
    if (!isLookFeature(name)) {
      throw new Error(`look=${value}: "${name}" is not one of ${LOOK_FEATURES.join(", ")}`);
    }
    if (entry.startsWith("-")) enabled.delete(name);
    else enabled.add(name);
  }
  return lookFrom(enabled);
}

function lookFrom(enabled: ReadonlySet<LookFeature>): LookSettings {
  return {
    plastic: enabled.has("plastic"),
    gtao: enabled.has("gtao"),
    outlines: enabled.has("outlines"),
    bevel: enabled.has("bevel"),
    shadows: enabled.has("shadows"),
    oit: enabled.has("oit"),
  };
}

function chunkTier(value: string | null): ChunkTier | null {
  switch (value) {
    case null:
    case "auto":
      return null;
    case "near":
    case "mid":
    case "far":
      return value;
    default:
      throw new Error(`tier=${value} is not one of auto, near, mid, far`);
  }
}

export function readEditorParams(search: string): EditorParams {
  const params = new URLSearchParams(search);
  return {
    showEditState: params.get("state") === "1",
    devReadouts: params.get("dev") === "1",
    api: params.get("api") === "webgl2" ? "webgl2" : "webgpu",
    tier: chunkTier(params.get("tier")),
    look: lookSettings(params.get("look")),
    openingDistanceLdu:
      params.get("dev") === "1" ? openingDistance(params.get("openingDistance")) : null,
  };
}
