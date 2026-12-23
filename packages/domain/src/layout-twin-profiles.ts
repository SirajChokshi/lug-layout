import { SIXTEENTHS_PER_LDU } from "@brr/math";

const INITIAL = 16;

export abstract class TwinProfiles {
  abstract readonly count: number;
  abstract caps(shape: number): number;
  abstract slides(shape: number): boolean;
  abstract internedCode(section: number): number;
  abstract internedSize(section: number): number;
  abstract span(section: number): number;
  abstract group(shape: number): number;
  abstract groupName(shape: number): string;
  abstract firstSection(shape: number): number;
  abstract sectionCount(shape: number): number;
  protected abstract maleCodeOf: Uint8Array;
  protected abstract femaleCodeOf: Uint8Array;

  maleCode(section: number): number {
    return this.maleCodeOf[section] ?? 0;
  }

  femaleCode(section: number): number {
    return this.femaleCodeOf[section] ?? 0;
  }
  protected abstract token(name: string): number;
  private mateGroupOf = new Int32Array(INITIAL);
  private leadOf = new Float64Array(INITIAL);
  private reachOf = new Float64Array(INITIAL);
  private axesOf = new Uint8Array(INITIAL);
  private mirror: (() => void) | null = null;

  protected shaped(shape: number, group: number, length: number): number {
    if (shape === this.axesOf.length) {
      const capacity = shape * 2;
      this.mateGroupOf = grown(this.mateGroupOf, new Int32Array(capacity));
      this.leadOf = grown(this.leadOf, new Float64Array(capacity));
      this.reachOf = grown(this.reachOf, new Float64Array(capacity));
      this.axesOf = grown(this.axesOf, new Uint8Array(capacity));
    }
    this.mateGroupOf[shape] = group;
    this.leadOf[shape] = 0;
    this.reachOf[shape] = length * SIXTEENTHS_PER_LDU;
    this.axesOf[shape] = 0;
    this.mirror?.();
    return shape;
  }

  follow(mirror: () => void): void {
    this.mirror = mirror;
    mirror();
  }

  directionless(shape: number): boolean {
    return (this.axesOf[shape] ?? 0) !== 0;
  }

  directionlessAxis(shape: number, gender: number): number {
    return (((this.axesOf[shape] ?? 0) >> (gender === 0 ? 0 : 4)) & 15) - 1;
  }

  mateGroup(shape: number): number {
    return this.mateGroupOf[shape] ?? 0;
  }

  spanLead(shape: number): number {
    return this.leadOf[shape] ?? 0;
  }

  spanReach(shape: number): number {
    return this.reachOf[shape] ?? 0;
  }

  twin(
    shape: number,
    axes: number,
    role: number,
    lead: number,
    reach: number,
    family: string,
  ): void {
    this.axesOf[shape] = axes;
    this.leadOf[shape] = lead;
    this.reachOf[shape] = reach;
    const first = this.firstSection(shape);
    if (role >= 0)
      for (let s = first; s < first + this.sectionCount(shape); s++)
        this.maleCodeOf[s] = this.femaleCodeOf[s] = role;
    this.mateGroupOf[shape] =
      family === "" ? this.group(shape) : this.token(`${this.groupName(shape)}\u0000${family}`);
  }
}

function grown<T extends Int32Array | Float64Array | Uint8Array>(from: T, to: T): T {
  to.set(from);
  return to;
}
