import { Euler, type Object3D } from "three/webgpu";

export const QUARTER_TURN_RADIANS = Math.PI / 2;
const QUARTER_TURNS_IN_A_TURN = 4;

const QUARTER_TURNS: ReadonlyArray<Euler> = Array.from(
  { length: QUARTER_TURNS_IN_A_TURN },
  (_, rot) => new Euler(0, rot * QUARTER_TURN_RADIANS, 0),
);

export function setQuarterTurns(object: Object3D, rot: number): void {
  const turn = QUARTER_TURNS[rot];
  if (turn) object.rotation.copy(turn);
  else object.rotation.set(0, rot * QUARTER_TURN_RADIANS, 0);
}
