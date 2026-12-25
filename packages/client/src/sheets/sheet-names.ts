import { characters, type ISheetTypeface } from "./sheet-typeface.ts";

const NAME_BREAKS = /(?<=[-_./])/u;

export interface WrappedName {
  readonly lines: ReadonlyArray<string>;
  readonly broken: boolean;
}

function namePieces(word: string): ReadonlyArray<string> {
  return word.split(NAME_BREAKS).filter((piece) => piece !== "");
}

export function longestNamePiece(line: string): number {
  return Math.max(
    0,
    ...line.split(" ").flatMap((word) => namePieces(word).map((piece) => characters(piece).length)),
  );
}

export function wrappedName(
  typeface: ISheetTypeface,
  name: string,
  sizeMm: number,
  widthMm: number,
): WrappedName {
  const fits = (line: string): boolean => typeface.widthMm(line, sizeMm) <= widthMm;
  const lines: string[] = [];
  let broken = false;
  let line = "";
  for (const word of name.split(" ")) {
    const spaced = line === "" ? word : `${line} ${word}`;
    if (fits(spaced)) {
      line = spaced;
      continue;
    }
    if (line !== "") lines.push(line);
    line = "";
    for (const piece of namePieces(word)) {
      if (fits(`${line}${piece}`)) {
        line = `${line}${piece}`;
        continue;
      }
      if (line !== "") lines.push(line);
      const split = typeface.wrapped(piece, sizeMm, widthMm);
      if (split.length > 1) broken = true;
      lines.push(...split.slice(0, -1));
      line = split.at(-1) ?? "";
    }
  }
  if (line !== "" || lines.length === 0) lines.push(line);
  return { lines, broken };
}
