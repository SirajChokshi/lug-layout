export class KeptPoints {
  private readonly points: Float64Array;
  private readonly nodes: Array<Element | undefined> = [];
  private width = -1;
  private height = -1;

  constructor(length: number) {
    this.points = new Float64Array(length);
  }

  resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.nodes.length = 0;
  }

  moved(i: number, node: Element, points: Float64Array, from: number, to: number): boolean {
    let moved = this.nodes[i] !== node;
    this.nodes[i] = node;
    for (let p = from; p < to; p++) {
      const point = points[p] ?? 0;
      if (this.points[p] === point) continue;
      this.points[p] = point;
      moved = true;
    }
    return moved;
  }
}
