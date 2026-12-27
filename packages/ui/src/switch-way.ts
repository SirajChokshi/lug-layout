import type { PlaySwitchView } from "@brr/client";

export function switchWay(view: PlaySwitchView): string {
  if (view.branch === null) return "Straight";
  if (view.branches === 1) return "Branching";
  return view.branch === "left" ? "Left" : "Right";
}
