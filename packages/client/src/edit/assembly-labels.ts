import { ASSEMBLY_ROOT, NO_NODE, type ModelAssembly } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import type { WorldBox } from "@brr/render";
import { BOX_FLOATS } from "./local-box.ts";
import type { AssemblyChildView, AssemblyView } from "./selection.ts";

const FILE_EXTENSION = /\.(?:ldr|dat|mpd|l3b)$/iu;
const SET_NUMBER_PREFIX = /^\d+(?:-\d+)? - /u;
const LOOSE_PARTS = "Loose parts";
const VEHICLE = "Vehicle";
const CLEAR_GAP_LDU = STUD_LDU / 2;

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

function pieceNode(assembly: ModelAssembly, instance: number): number {
  const child = assembly.childHolding(ASSEMBLY_ROOT, instance);
  return child === NO_NODE || assembly.kindOf(child) === "loose" ? NO_NODE : child;
}

function pieceInstances(assembly: ModelAssembly, instance: number): ArrayLike<number> {
  const node = pieceNode(assembly, instance);
  return node === NO_NODE ? [instance] : assembly.instances(node);
}

function inPiece(assembly: ModelAssembly, node: number, instance: number, part: number): boolean {
  return node === NO_NODE ? part === instance : assembly.holds(node, part);
}

function partCount(assembly: ModelAssembly): number {
  return assembly.instances(ASSEMBLY_ROOT).length;
}

function isPart(assembly: ModelAssembly, instance: number): boolean {
  return Number.isInteger(instance) && instance >= 0 && instance < partCount(assembly);
}

export function pieceSubmodel(
  assembly: ModelAssembly,
  instance: number,
  root: string,
): string | null {
  if (!isPart(assembly, instance)) return null;
  const node = pieceNode(assembly, instance);
  return node === NO_NODE ? null : assemblyLabel(assembly, node, root);
}

export function standsApart(
  assembly: ModelAssembly,
  instance: number,
  partBoxes: ArrayLike<number>,
): boolean {
  if (!isPart(assembly, instance)) return false;
  const node = pieceNode(assembly, instance);
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let restMinX = Number.POSITIVE_INFINITY;
  let restMinZ = Number.POSITIVE_INFINITY;
  let restMaxX = Number.NEGATIVE_INFINITY;
  let restMaxZ = Number.NEGATIVE_INFINITY;
  const parts = partCount(assembly);
  for (let part = 0; part < parts; part++) {
    const b = part * BOX_FLOATS;
    const x0 = partBoxes[b] ?? 0;
    const z0 = partBoxes[b + 2] ?? 0;
    const x1 = partBoxes[b + 3] ?? 0;
    const z1 = partBoxes[b + 5] ?? 0;
    if (inPiece(assembly, node, instance, part)) {
      minX = Math.min(minX, x0);
      minZ = Math.min(minZ, z0);
      maxX = Math.max(maxX, x1);
      maxZ = Math.max(maxZ, z1);
    } else {
      restMinX = Math.min(restMinX, x0);
      restMinZ = Math.min(restMinZ, z0);
      restMaxX = Math.max(restMaxX, x1);
      restMaxZ = Math.max(restMaxZ, z1);
    }
  }
  if (restMaxX < restMinX) return false;
  const gap = Math.max(restMinX - maxX, minX - restMaxX, restMinZ - maxZ, minZ - restMaxZ);
  if (gap <= CLEAR_GAP_LDU) return false;
  return (maxX - minX) * (maxZ - minZ) < (restMaxX - restMinX) * (restMaxZ - restMinZ);
}

function widestPart(assembly: ModelAssembly, partBoxes: ArrayLike<number>): number {
  let widest = -1;
  let area = 0;
  const parts = partCount(assembly);
  for (let part = 0; part < parts; part++) {
    const b = part * BOX_FLOATS;
    const covered =
      ((partBoxes[b + 3] ?? 0) - (partBoxes[b] ?? 0)) *
      ((partBoxes[b + 5] ?? 0) - (partBoxes[b + 2] ?? 0));
    if (covered > area) {
      area = covered;
      widest = part;
    }
  }
  return widest;
}

export function pastBase(
  assembly: ModelAssembly,
  instance: number,
  partBoxes: ArrayLike<number>,
  x: number,
  z: number,
): boolean {
  if (!isPart(assembly, instance)) return false;
  const base = widestPart(assembly, partBoxes);
  if (base < 0 || inPiece(assembly, pieceNode(assembly, instance), instance, base)) return false;
  const at = base * BOX_FLOATS;
  const baseMinX = partBoxes[at] ?? 0;
  const baseMinZ = partBoxes[at + 2] ?? 0;
  const baseMaxX = partBoxes[at + 3] ?? 0;
  const baseMaxZ = partBoxes[at + 5] ?? 0;
  if (x >= baseMinX && x <= baseMaxX && z >= baseMinZ && z <= baseMaxZ) return false;
  let minX = baseMinX;
  let minZ = baseMinZ;
  let maxX = baseMaxX;
  let maxZ = baseMaxZ;
  const parts = partCount(assembly);
  for (let part = 0; part < parts; part++) {
    const b = part * BOX_FLOATS;
    const x0 = partBoxes[b] ?? 0;
    const z0 = partBoxes[b + 2] ?? 0;
    const x1 = partBoxes[b + 3] ?? 0;
    const z1 = partBoxes[b + 5] ?? 0;
    const gap = Math.max(baseMinX - x1, x0 - baseMaxX, baseMinZ - z1, z0 - baseMaxZ);
    if (gap > CLEAR_GAP_LDU) continue;
    minX = Math.min(minX, x0);
    minZ = Math.min(minZ, z0);
    maxX = Math.max(maxX, x1);
    maxZ = Math.max(maxZ, z1);
  }
  const baseArea = (baseMaxX - baseMinX) * (baseMaxZ - baseMinZ);
  return baseArea * 2 > (maxX - minX) * (maxZ - minZ);
}

export function pieceBox(
  assembly: ModelAssembly,
  instance: number,
  worldPartBoxes: Float64Array,
): WorldBox {
  return instancesBox(pieceInstances(assembly, instance), worldPartBoxes);
}

export function assemblyBox(
  assembly: ModelAssembly,
  node: number,
  worldPartBoxes: Float64Array,
): WorldBox {
  return instancesBox(assembly.instances(node), worldPartBoxes);
}

function instancesBox(instances: ArrayLike<number>, worldPartBoxes: Float64Array): WorldBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < instances.length; i++) {
    const b = (instances[i] ?? 0) * BOX_FLOATS;
    minX = Math.min(minX, worldPartBoxes[b] ?? 0);
    minY = Math.min(minY, worldPartBoxes[b + 1] ?? 0);
    minZ = Math.min(minZ, worldPartBoxes[b + 2] ?? 0);
    maxX = Math.max(maxX, worldPartBoxes[b + 3] ?? 0);
    maxY = Math.max(maxY, worldPartBoxes[b + 4] ?? 0);
    maxZ = Math.max(maxZ, worldPartBoxes[b + 5] ?? 0);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}
