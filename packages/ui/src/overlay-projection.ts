import { PROJECTED_NDC_X, PROJECTED_NDC_Y } from "@brr/client";

export function screenX(points: Float64Array, at: number, width: number): number {
  return (((points[at + PROJECTED_NDC_X] ?? 0) + 1) / 2) * width;
}

export function screenY(points: Float64Array, at: number, height: number): number {
  return ((1 - (points[at + PROJECTED_NDC_Y] ?? 0)) / 2) * height;
}

export function setVisible(node: SVGGElement, visible: boolean): void {
  if ((node.getAttribute("visibility") === "visible") === visible) return;
  node.setAttribute("visibility", visible ? "visible" : "hidden");
}
