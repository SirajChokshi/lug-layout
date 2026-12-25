import { consistMembers, type ConsistPose } from "@brr/domain";
import type { BundleModelEntry } from "@brr/schema/bundle";
import { builderName } from "../outcomes/builder-name.ts";

const SET_MODEL_NAME = /^(?<number>\d+-\d+)(?!\d)(?<variant>.*)$/u;
const VARIANT_SEPARATORS = /[\s_.-]+/gu;

export function modelLabel(
  entry: Pick<BundleModelEntry, "name" | "origin" | "set" | "sections">,
): string {
  if (entry.origin === "generated") {
    const title = entry.sections[0]?.title;
    return title === undefined ? entry.name : builderName(title);
  }
  if (!entry.set) return entry.name;
  const named = SET_MODEL_NAME.exec(entry.name)?.groups;
  const variant = (named?.["variant"] ?? "").replace(VARIANT_SEPARATORS, " ").trim();
  const title = `${named?.["number"] ?? entry.name} ${entry.set.name}`;
  return `${variant === "" ? title : `${title}, ${variant}`} (${entry.set.year})`;
}

const YEAR_SUFFIX = / \(\d{4}\)$/u;

export function withoutYear(label: string): string {
  return label.replace(YEAR_SUFFIX, "");
}

export function consistLabel(vehicleLabels: ReadonlyArray<string>): string {
  const [lead, ...behind] = vehicleLabels;
  const name = withoutYear(lead ?? "");
  return behind.length === 0 ? name : `${name} + ${behind.length}`;
}

export function trainLabel(pose: ConsistPose, vehicleLabel: (refId: number) => string): string {
  return pose.name ?? consistLabel(consistMembers(pose).map(({ refId }) => vehicleLabel(refId)));
}
