import { readFile } from "node:fs/promises";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";

export const PART_ROLES_FILE = "part-roles.json";

export const DerivedRole = v.picklist(["ground", "road", "detail", "track"]);
export type DerivedRole = v.InferOutput<typeof DerivedRole>;

export const RoadCellsReport = v.object({
  parts: v.array(
    v.object({ part: v.string(), roadCells: v.pipe(v.number(), v.integer(), v.minValue(0)) }),
  ),
});
export type RoadCellsReport = v.InferOutput<typeof RoadCellsReport>;

const PartRolesFile = v.object({
  parts: v.array(v.object({ part: v.string(), role: DerivedRole })),
});

export interface RoleEvidence {
  readonly part: string;
  readonly track: boolean;
  readonly roadCells: number;
  readonly standsOnlyOnTable: boolean;
  readonly ramp: boolean;
}

export interface DerivedPartRole extends RoleEvidence {
  readonly role: DerivedRole;
}

export const PART_ROLE_DERIVATION = {
  track: "a railway wheelset rides one of its end faces (track-gate.json)",
  road: "its baked top surface has a road cell: a flat cell at the part's top with no upright stud standing on it, or a pocket with a stud sunk in it (brick_compile::road_cells, the rule brick-roads' surface_of_parts applies to a part placed alone)",
  ground:
    "it stands only on the table (geometry.json tablePlane.parts, brick_solid::table) and has no road cell",
  detail: "rampFacts finds a ramp on its top (level-crossing.json ramps)",
  exclusive:
    "every palette part fits exactly one rule; facts fails on a part that fits none or more than one, naming it",
} as const;

const RULES: ReadonlyArray<readonly [DerivedRole, (evidence: RoleEvidence) => boolean]> = [
  ["track", (evidence) => evidence.track],
  ["road", (evidence) => evidence.roadCells > 0],
  ["ground", (evidence) => evidence.standsOnlyOnTable && evidence.roadCells === 0],
  ["detail", (evidence) => evidence.ramp],
];

export function derivePartRoles(
  evidence: ReadonlyArray<RoleEvidence>,
): ReadonlyArray<DerivedPartRole> {
  const problems: string[] = [];
  const roles: DerivedPartRole[] = [];
  for (const part of evidence) {
    const fits = RULES.filter(([, rule]) => rule(part)).map(([role]) => role);
    const [role, ...more] = fits;
    if (role === undefined) {
      problems.push(
        `${part.part} fits no role: no railway wheelset rides it, its top has no road cell, it doesn't stand only on the table, and it isn't a ramp`,
      );
    } else if (more.length > 0) {
      problems.push(`${part.part} fits more than one role: ${fits.join(", ")}`);
    } else {
      roles.push({ ...part, role });
    }
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return roles;
}

export async function readPartRoles(path: string): Promise<ReadonlyMap<string, DerivedRole>> {
  const file = decodedOrThrow(
    decode(PartRolesFile, JSON.parse(await readFile(path, "utf8"))),
    path,
  );
  return new Map(file.parts.map(({ part, role }) => [part, role]));
}
