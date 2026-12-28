export interface CrossingOwner {
  readonly segment: number;
  readonly source: number;
}

export interface PlanCrossing {
  readonly owners: ReadonlyArray<CrossingOwner>;
  readonly missing: ReadonlyArray<string>;
}
