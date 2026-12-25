export function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

export function seeded(seed: number): () => number {
  const next = lcg(seed);
  return () => next() / 2 ** 32;
}

export function pick<T>(random: () => number, choices: ReadonlyArray<T>): T {
  const choice = choices[Math.floor(random() * choices.length)];
  if (choice === undefined) throw new Error("nothing to pick from");
  return choice;
}
