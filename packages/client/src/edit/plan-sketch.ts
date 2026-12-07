const POINT_FLOATS = 2;
const SKETCH_INK = "#333333";
const MARGIN_SHARE = 0.06;

function rounded(value: number): string {
  return String(Math.round(value));
}

function outlinePath(outline: Float64Array): string {
  const steps: string[] = [];
  for (let at = 0; at + 1 < outline.length; at += POINT_FLOATS) {
    steps.push(
      `${at === 0 ? "M" : "L"}${rounded(outline[at] ?? 0)} ${rounded(outline[at + 1] ?? 0)}`,
    );
  }
  return steps.length === 0 ? "" : `${steps.join("")}Z`;
}

export function planSketch(outlines: ReadonlyArray<Float64Array>): string | null {
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const outline of outlines) {
    for (let at = 0; at + 1 < outline.length; at += POINT_FLOATS) {
      const x = outline[at] ?? 0;
      const z = outline[at + 1] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  if (!(minX < maxX && minZ < maxZ)) return null;
  const margin = Math.max(maxX - minX, maxZ - minZ) * MARGIN_SHARE;
  const view = [minX - margin, minZ - margin, maxX - minX + 2 * margin, maxZ - minZ + 2 * margin]
    .map(rounded)
    .join(" ");
  const path = outlines.map(outlinePath).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}"><path fill="${SKETCH_INK}" d="${path}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
