const LAST_STAMP = 0x7fffffff;

export class ComponentSupport {
  private stamp = 0;
  private seen = new Int32Array(0);
  private supportedStamp = new Int32Array(0);
  private lowest = new Int32Array(0);
  private order = new Int32Array(0);
  private seenCount = 0;

  begin(components: number): void {
    if (this.seen.length < components) {
      this.seen = new Int32Array(components);
      this.supportedStamp = new Int32Array(components);
      this.lowest = new Int32Array(components);
      this.order = new Int32Array(components);
      this.stamp = 0;
    } else if (this.stamp === LAST_STAMP) {
      this.seen.fill(0);
      this.supportedStamp.fill(0);
      this.stamp = 0;
    }
    this.stamp++;
    this.seenCount = 0;
  }

  support(component: number): void {
    this.supportedStamp[component] = this.stamp;
  }

  offerLowest(component: number, index: number, yPlates: number, lowestYPlates: number): void {
    if (this.seen[component] !== this.stamp) {
      this.seen[component] = this.stamp;
      this.order[this.seenCount++] = component;
      this.lowest[component] = index;
    } else if (yPlates < lowestYPlates) {
      this.lowest[component] = index;
    }
  }

  lowestOf(component: number): number {
    return this.seen[component] === this.stamp ? (this.lowest[component] ?? -1) : -1;
  }

  get count(): number {
    return this.seenCount;
  }

  componentAt(k: number): number {
    return this.order[k] ?? 0;
  }

  supported(component: number): boolean {
    return this.supportedStamp[component] === this.stamp;
  }
}
