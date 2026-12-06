export interface LatticeCell {
  readonly x: number;
  readonly z: number;
}

export interface KeyboardStep {
  readonly kind: "keyboard-step";
  readonly cell: LatticeCell;
  readonly dx: number;
  readonly dz: number;
}
