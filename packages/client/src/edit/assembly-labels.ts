import { ASSEMBLY_ROOT, NO_NODE, type ModelAssembly } from "@brr/domain";
import type { WorldBox } from "@brr/render";
import { BOX_FLOATS } from "./local-box.ts";
import type { AssemblyChildView, AssemblyView } from "./selection.ts";

const FILE_EXTENSION = /\.(?:ldr|dat|mpd|l3b)$/iu;
const SET_NUMBER_PREFIX = /^\d+(?:-\d+)? - /u;
const LOOSE_PARTS = "Loose parts";
const VEHICLE = "Vehicle";

function fileLabel(name: string): string {
  const file = name.split("/").at(-1) ?? name;
  const bare = file.replace(FILE_EXTENSION, "").replace(SET_NUMBER_PREFIX, "").trim();
  return bare === "" ? file : `${bare.charAt(0).toUpperCase()}${bare.slice(1)}`;
}

function carriedLabel(assembly: ModelAssembly, node: number, root: string): string {
  const pieces = assembly
    .children(node)
    .filter((child) => assembly.kindOf(child) !== "loose")
    .toSorted((a, b) => assembly.instances(b).length - assembly.instances(a).length);
  const [biggest, second] = pieces;
  if (biggest === undefined) return VEHICLE;
  const main = baseLabel(assembly, biggest, root);
  if (second === undefined) return main;
  if (pieces.length === 2) return `${main} with ${baseLabel(assembly, second, root)}`;
  return `${main} with ${pieces.length - 1} more pieces`;
}

function baseLabel(assembly: ModelAssembly, node: number, root: string): string {
  if (node === ASSEMBLY_ROOT) return root;
  const name = assembly.nameOf(node);
  if (name !== "") return fileLabel(name);
  return assembly.kindOf(node) === "vehicle" ? carriedLabel(assembly, node, root) : LOOSE_PARTS;
}

export function assemblyLabel(assembly: ModelAssembly, node: number, root: string): string {
  const label = baseLabel(assembly, node, root);
  const parent = assembly.parentOf(node);
  if (parent === NO_NODE) return label;
  const siblings = assembly
    .children(parent)
    .filter((sibling) => baseLabel(assembly, sibling, root) === label);
  if (siblings.length < 2) return label;
  return `${label} (${siblings.indexOf(node) + 1})`;
}

export function assemblyView(assembly: ModelAssembly, node: number, root: string): AssemblyView {
  return {
    path: assembly.path(node).map((step) => ({
      node: step,
      label: assemblyLabel(assembly, step, root),
    })),
    children: assembly.children(node).map((child): AssemblyChildView => ({
      node: child,
      label: assemblyLabel(assembly, child, root),
      kind: assembly.kindOf(child),
      parts: assembly.instances(child).length,
      pieces: assembly.children(child).length,
    })),
  };
}

export function assemblyBox(
  assembly: ModelAssembly,
  node: number,
  worldPartBoxes: Float64Array,
): WorldBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const instance of assembly.instances(node)) {
    const b = instance * BOX_FLOATS;
    minX = Math.min(minX, worldPartBoxes[b] ?? 0);
    minY = Math.min(minY, worldPartBoxes[b + 1] ?? 0);
    minZ = Math.min(minZ, worldPartBoxes[b + 2] ?? 0);
    maxX = Math.max(maxX, worldPartBoxes[b + 3] ?? 0);
    maxY = Math.max(maxY, worldPartBoxes[b + 4] ?? 0);
    maxZ = Math.max(maxZ, worldPartBoxes[b + 5] ?? 0);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}
