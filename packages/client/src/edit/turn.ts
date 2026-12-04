export type TurnDirection = 1 | -1;

const QUARTER_TURNS = 4;

export function quarterTurned(rot: number, turns: number): number {
  return (((rot + turns) % QUARTER_TURNS) + QUARTER_TURNS) % QUARTER_TURNS;
}

export function shortestTurns(from: number, to: number): number {
  const turns = quarterTurned(to, -from);
  return turns > QUARTER_TURNS / 2 ? turns - QUARTER_TURNS : turns;
}
