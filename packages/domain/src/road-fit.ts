export class RoadFit {
  metCells = 0;
  equalCells = 0;
  joinedCells = 0;
  joinedRoadCells = 0;
  mismatchedCells = 0;
  overlappingCells = 0;

  reset(): this {
    this.metCells = 0;
    this.equalCells = 0;
    this.joinedCells = 0;
    this.joinedRoadCells = 0;
    this.mismatchedCells = 0;
    this.overlappingCells = 0;
    return this;
  }
}
