import type { ImportedFile } from "@brr/schema/world";
import type { FrameSource } from "./frame-variant.ts";
import type { ModelFileInput } from "./world-session.ts";

export interface FrameTurn {
  readonly turn: ArrayLike<number>;
  readonly shift: ArrayLike<number>;
}

const FIRST_FILE = /^[ \t]*0[ \t]+FILE[ \t]+(?<name>\S.*?)[ \t]*$/mu;
const EXTENSION = /\.[^.]*$/u;
const TRAILING_NEWLINE = /\r?\n$/u;
const FRAME_ORIGIN_META = "0 !BRR FRAME ORIGIN";
const INHERITED_COLOUR = 16;
const NAME_DIGITS = 16;
const LDRAW_SIGNS = [1, -1, -1] as const;

function exact(value: number): string {
  return String(value + 0);
}

function ldrawTurn(turn: ArrayLike<number>): string {
  const cells: string[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      cells.push(exact((LDRAW_SIGNS[r] ?? 1) * (turn[r * 3 + c] ?? 0) * (LDRAW_SIGNS[c] ?? 1)));
    }
  }
  return cells.join(" ");
}

export function frameTurnKey(frame: FrameTurn): string {
  return [...Array.from(frame.turn), ...Array.from(frame.shift)].map(exact).join("_");
}

function section(name: string, text: string): ReadonlyArray<string> {
  return [`0 FILE ${name}`, text.replace(TRAILING_NEWLINE, "")];
}

export function turnedFrameVariantFile(
  source: ImportedFile,
  frame: FrameSource,
  turned: FrameTurn,
): ModelFileInput {
  const tag = source.sha256.slice(0, NAME_DIGITS);
  const mainModel = FIRST_FILE.exec(frame.text)?.groups?.["name"];
  const inner = mainModel ?? `brr-frame-${tag}.ldr`;
  const key = frameTurnKey(turned).replaceAll("-", "m").replaceAll(".", "p");
  const wrapper = `brr-frame-${tag}-${key}.ldr`;
  const stem = source.name.replace(EXTENSION, "");
  const [x, y, z] = [0, 1, 2].map((k) => exact(turned.shift[k] ?? 0));
  const lines = [
    `0 FILE ${wrapper}`,
    `0 ${source.name}, ${x} ${y} ${z} LDU from its own origin`,
    `0 Name: ${wrapper}`,
    FRAME_ORIGIN_META,
    `1 ${INHERITED_COLOUR} ${x} ${exact(-(turned.shift[1] ?? 0))} ${exact(-(turned.shift[2] ?? 0))} ${ldrawTurn(turned.turn)} ${inner}`,
    ...(mainModel === undefined
      ? section(inner, frame.text)
      : [frame.text.replace(TRAILING_NEWLINE, "")]),
    ...frame.customFiles.flatMap((file) => section(file.name, file.text)),
    "",
  ];
  return {
    name: `${stem} seated.ldr`,
    bytes: new TextEncoder().encode(lines.join("\n")),
  };
}
