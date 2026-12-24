const WEIGHTS = [0.2126, 0.7152, 0.0722] as const;

export function channels(color: string): number[] {
  return (color.match(/\d+(\.\d+)?/gu) ?? []).slice(0, 3).map(Number);
}

function luminance(rgb: ReadonlyArray<number>): number {
  return rgb.reduce((sum, channel, i) => {
    const s = channel / 255;
    const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return sum + linear * (WEIGHTS[i] ?? 0);
  }, 0);
}

export function contrast(one: ReadonlyArray<number>, other: ReadonlyArray<number>): number {
  const [light, dark] = [luminance(one), luminance(other)].toSorted((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}
