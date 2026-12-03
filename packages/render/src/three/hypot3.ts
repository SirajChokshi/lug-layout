export function hypot3Of(deltas: Float64Array, out: Float64Array, at: number): void {
  const ax = Math.abs(deltas[0] ?? 0);
  const ay = Math.abs(deltas[1] ?? 0);
  const az = Math.abs(deltas[2] ?? 0);
  let max = 0;
  if (ax > max) max = ax;
  if (ay > max) max = ay;
  if (az > max) max = az;
  if (max === Number.POSITIVE_INFINITY) {
    out[at] = Number.POSITIVE_INFINITY;
    return;
  }
  if (Number.isNaN(ax) || Number.isNaN(ay) || Number.isNaN(az)) {
    out[at] = Number.NaN;
    return;
  }
  if (max === 0) {
    out[at] = 0;
    return;
  }
  let sum = 0;
  let compensation = 0;
  let n = ax / max;
  let summand = n * n - compensation;
  let preliminary = sum + summand;
  compensation = preliminary - sum - summand;
  sum = preliminary;
  n = ay / max;
  summand = n * n - compensation;
  preliminary = sum + summand;
  compensation = preliminary - sum - summand;
  sum = preliminary;
  n = az / max;
  summand = n * n - compensation;
  preliminary = sum + summand;
  sum = preliminary;
  out[at] = Math.sqrt(sum) * max;
}
