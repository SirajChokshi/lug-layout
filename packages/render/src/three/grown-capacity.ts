export function grownCapacity(capacity: number, needed: number): number {
  return Math.max(needed, capacity * 2);
}
