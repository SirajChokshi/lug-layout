const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu;
const MILS = "mils";

export function namesMils(text: string): boolean {
  return (text.match(WORD) ?? []).some((word) => word.toLowerCase() === MILS);
}
