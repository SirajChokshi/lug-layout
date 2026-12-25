export function countFromEnvironment(name: string, fallback: number): number {
  const given = process.env[name];
  if (given === undefined || given === "") return fallback;
  const count = Number(given);
  if (!Number.isInteger(count) || count < 1) throw new Error(`${name} ${given} is not a count`);
  return count;
}
