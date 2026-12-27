export const PLAIN_NUMBER = 1;

export interface NumberedName {
  readonly name: string;
  readonly number: number;
  readonly author?: string;
}

export function numberedText(
  { name, number, author }: NumberedName,
  maxLength = Number.POSITIVE_INFINITY,
): string {
  const suffix = author === undefined ? ` (${number})` : ` (${number}) · ${author}`;
  return `${name.slice(0, Math.max(0, maxLength - suffix.length)).trimEnd()}${suffix}`;
}

export function unusedName(
  name: string,
  taken: ReadonlySet<string>,
  maxLength = Number.POSITIVE_INFINITY,
): string {
  if (!taken.has(name)) return name;
  for (let number = PLAIN_NUMBER + 1; ; number++) {
    const numbered = numberedText({ name, number }, maxLength);
    if (!taken.has(numbered)) return numbered;
  }
}

export function firstNumberedName(noun: string, taken: ReadonlySet<string>): string {
  for (let number = 1; ; number++) {
    const name = `${noun} ${number}`;
    if (!taken.has(name)) return name;
  }
}
