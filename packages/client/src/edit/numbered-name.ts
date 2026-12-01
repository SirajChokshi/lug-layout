const FIRST_NUMBER = 2;

export interface NumberedName {
  readonly name: string;
  readonly number: number;
}

export function numberedText(
  { name, number }: NumberedName,
  maxLength = Number.POSITIVE_INFINITY,
): string {
  const suffix = ` (${number})`;
  return `${name.slice(0, Math.max(0, maxLength - suffix.length)).trimEnd()}${suffix}`;
}

export function freeName(
  name: string,
  taken: ReadonlySet<string>,
  maxLength = Number.POSITIVE_INFINITY,
): NumberedName | null {
  if (!taken.has(name)) return null;
  for (let number = FIRST_NUMBER; ; number++) {
    const numbered = { name, number };
    if (!taken.has(numberedText(numbered, maxLength))) return numbered;
  }
}
