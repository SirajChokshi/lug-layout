export type ShowcaseDrag = "orbit" | "pan";

export function showcaseDrag(extending: boolean, planView: boolean): ShowcaseDrag {
  return extending || planView ? "pan" : "orbit";
}
