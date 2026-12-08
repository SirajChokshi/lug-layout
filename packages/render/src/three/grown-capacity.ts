export function grownCapacity(capacity: number, needed: number): number {
  return Math.max(needed, capacity * 2);
}

export function slimCapacity(capacity: number, needed: number): number {
  return Math.max(needed, capacity + Math.ceil(capacity / 4));
}
