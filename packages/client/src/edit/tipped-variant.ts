import type { ImportedFile } from "@brr/schema/world";
import type { FrameSource } from "./frame-variant.ts";
import { orientationOfIndex, partFrameLine } from "./part-frame-reference.ts";
import type { ModelFileInput } from "./world-session.ts";

const FIRST_FILE = /^[ \t]*0[ \t]+FILE[ \t]+(?<name>\S.*?)[ \t]*$/mu;
const EXTENSION = /\.[^.]*$/u;
const TRAILING_NEWLINE = /\r?\n$/u;
const INHERITED_COLOUR = 16;
const NAME_DIGITS = 16;
const AT_ITS_ORIGIN = [0, 0, 0] as const;

export function tippedVariantFile(
  source: ImportedFile,
  frame: FrameSource,
  orientation: number,
): ModelFileInput {
  const tag = source.sha256.slice(0, NAME_DIGITS);
  const mainModel = FIRST_FILE.exec(frame.text)?.groups?.["name"];
  const inner = mainModel ?? `brr-tip-${tag}.ldr`;
  const wrapper = `brr-tip-${tag}-${orientation}.ldr`;
  const stem = source.name.replace(EXTENSION, "");
  const turned = orientationOfIndex(orientation);
  const text = frame.text.replace(TRAILING_NEWLINE, "");
  const lines = [
    `0 FILE ${wrapper}`,
    `0 ${source.name}, tipped to orientation ${orientation}`,
    `0 Name: ${wrapper}`,
    partFrameLine(INHERITED_COLOUR, inner, { ...turned, offset: AT_ITS_ORIGIN }),
    ...(mainModel === undefined ? [`0 FILE ${inner}`, text] : [text]),
    ...frame.customFiles.flatMap((file) => [
      `0 FILE ${file.name}`,
      file.text.replace(TRAILING_NEWLINE, ""),
    ]),
    "",
  ];
  return {
    name: `${stem} (tipped).ldr`,
    bytes: new TextEncoder().encode(lines.join("\n")),
  };
}
