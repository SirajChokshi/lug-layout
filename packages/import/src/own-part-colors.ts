import { isDirectColor, MAIN_COLOR } from "@brr/catalog/colors";
import type { FileColor } from "@brr/schema/bundle";
import type { ModelRead } from "./brick-compiler.ts";
import { sha256Hex } from "./verified-files.ts";

const COLOR_DEFINITION = /^\s*0\s+!COLOUR\s.*?\sCODE\s+(?<code>\d+)(?=\s|$)/u;
const SCOPED_LINE = /^\s*(?:1|0\s+!COLOUR)\s/u;
const COLORED_LINE = /^(\s*[134]\s+)(\S+)(?=\s)/u;
const LDCAD_COLOR = /(\[(?:donCol|color)=)([^\]\s]+)(?=\])/gu;
const COLOR_TOKEN = /^(?:0x[\da-f]+|\d+)$/iu;
const EDGE_COLOR = 24;
const UNTURNED = "0 0 0 1 0 0 0 1 0 0 0 1";
const CODES_IN_RANGE = 0x1000000;
const HEX_RADIX = 16;
const CODE_HEX_DIGITS = 6;
const utf8 = new TextEncoder();

interface OwnSection {
  readonly text: string;
  readonly fileColors: ReadonlySet<FileColor>;
  readonly unknownColors: ReadonlySet<number>;
}

export type OwnColors = ReadonlyMap<string, FileColor>;

export function definedCodes(texts: ReadonlyArray<string>): ReadonlySet<number> {
  const codes = new Set<number>();
  for (const line of texts.flatMap((text) => text.split("\n"))) {
    const code = COLOR_DEFINITION.exec(line)?.groups?.["code"];
    if (code !== undefined) codes.add(Number(code));
  }
  codes.delete(MAIN_COLOR);
  codes.delete(EDGE_COLOR);
  return codes;
}

function recolored(line: string, draw: (code: number) => number): string {
  const swap = (whole: string, lead: string, token: string): string => {
    if (!COLOR_TOKEN.test(token)) return whole;
    const code = Number(token);
    const drawn = draw(code);
    return drawn === code ? whole : `${lead}${drawn}`;
  };
  return line.includes("!LDCAD")
    ? line.replace(LDCAD_COLOR, swap)
    : line.replace(COLORED_LINE, swap);
}

function mapUses(
  section: number,
  text: string,
  map: (line: string, useOf: (code: number) => string) => string,
): string {
  let definitions = 0;
  return text
    .split("\n")
    .map((line) => {
      if (COLOR_DEFINITION.test(line)) definitions += 1;
      return map(line, (code) => `colour-${section}-${definitions}-${code}.dat`);
    })
    .join("\n");
}

export function placingOwnColors(
  text: string,
  sources: ReadonlyMap<string, string>,
  looping: ReadonlySet<string>,
  codes: ReadonlySet<number>,
): string {
  const asked = new Set<string>();
  const sections = [...sources].map(([name, source], section) => {
    if (looping.has(name)) return "";
    const placed = mapUses(section, source, (line, useOf) => {
      const lines = SCOPED_LINE.test(line) ? [line] : [];
      recolored(line, (code) => {
        const use = useOf(code);
        if (codes.has(code) && !asked.has(use)) lines.push(`1 ${code} ${UNTURNED} ${use}`);
        asked.add(use);
        return code;
      });
      return lines.join("\n");
    });
    return `0 FILE ${name}\n0 !LDRAW_ORG Model\n${placed}`;
  });
  return [text, ...sections].join("\n");
}

export function definitionText(color: FileColor): string {
  return JSON.stringify({ ...color, section: "", drawnAs: 0, instances: 0 });
}

async function ownCode(color: FileColor, taken: ReadonlySet<number>): Promise<number> {
  if (isDirectColor(color.drawnAs)) return color.drawnAs;
  const digest = await sha256Hex(utf8.encode(definitionText(color)));
  const range = color.drawnAs - (color.drawnAs % CODES_IN_RANGE);
  let code = Number.parseInt(digest.slice(0, CODE_HEX_DIGITS), HEX_RADIX);
  while (taken.has(range + code)) code = (code + 1) % CODES_IN_RANGE;
  return range + code;
}

export async function ownColors(
  { parts, instancePart, instanceColor, fileColors }: ModelRead,
  usedCodes: Iterable<number>,
): Promise<OwnColors> {
  const taken = new Set(usedCodes);
  const codes = new Map<string, number>();
  const drawn = new Map<string, FileColor>();
  for (const color of fileColors) {
    const definition = definitionText(color);
    const drawnAs = codes.get(definition) ?? (await ownCode(color, taken));
    codes.set(definition, drawnAs);
    taken.add(drawnAs);
    drawn.set(`${color.drawnAs}-${color.code}.dat`, { ...color, drawnAs });
  }
  const colors = new Map<string, FileColor>();
  for (const [instance, part] of instancePart.entries()) {
    const use = parts[part] ?? "";
    const color = drawn.get(`${instanceColor[instance]}-${use.split("-").at(-1)}`);
    if (color !== undefined && !colors.has(use)) colors.set(use, color);
  }
  return colors;
}

export function ownSections(
  sources: ReadonlyMap<string, string>,
  colors: OwnColors,
  ldconfig: ReadonlySet<number>,
): ReadonlyMap<string, OwnSection> {
  return new Map(
    [...sources].map(([name, source], section) => {
      const fileColors = new Set<FileColor>();
      const unknownColors = new Set<number>();
      const text = mapUses(section, source, (line, useOf) =>
        recolored(line, (code) => {
          const color = colors.get(useOf(code));
          if (color !== undefined) {
            fileColors.add(color);
            return color.drawnAs;
          }
          if (isDirectColor(code) || ldconfig.has(code)) return code;
          unknownColors.add(code);
          return MAIN_COLOR;
        }),
      );
      return [name, { text, fileColors, unknownColors }];
    }),
  );
}
