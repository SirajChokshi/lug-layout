import type { SolverFamily } from "@brr/domain";

export const SOLVER_FAMILIES: ReadonlyArray<SolverFamily> = ["studs", "sparse"];
export const TRACK_FAMILY = SOLVER_FAMILIES.length;
