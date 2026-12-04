export function planeHypotInto(
  values: Float64Array,
  at: number,
  out: Float64Array,
  to: number,
): void {
  const x = Math.abs(values[at] ?? 0);
  const z = Math.abs(values[at + 1] ?? 0);
  if (x === Infinity || z === Infinity) {
    out[to] = Infinity;
    return;
  }
  if (Number.isNaN(x) || Number.isNaN(z)) {
    out[to] = x + z;
    return;
  }
  const largest = x > z ? x : z;
  if (largest === 0) {
    out[to] = largest;
    return;
  }
  const a = x / largest;
  const b = z / largest;
  out[to] = Math.sqrt(a * a + b * b) * largest;
}

export function planeHypot(dx: number, dz: number): number {
  const x = Math.abs(dx);
  const z = Math.abs(dz);
  if (x === Infinity) return x;
  if (z === Infinity) return z;
  if (Number.isNaN(x) || Number.isNaN(z)) return x + z;
  const largest = x > z ? x : z;
  if (largest === 0) return largest;
  const a = x / largest;
  const b = z / largest;
  return Math.sqrt(a * a + b * b) * largest;
}
