import type { ImportedFile } from "@brr/schema/world";
import type { FrameSource } from "./frame-variant.ts";
import { orientationOfIndex, partFrameLine } from "./part-frame-reference.ts";
import type { ModelFileInput } from "./world-session.ts";
import { wrappedModel } from "./wrapped-model.ts";

const EXTENSION = /\.[^.]*$/u;
const INHERITED_COLOUR = 16;
const NAME_DIGITS = 16;
const AT_ITS_ORIGIN = [0, 0, 0] as const;

export function tippedVariantFile(
  source: ImportedFile,
  frame: FrameSource,
  orientation: number,
): ModelFileInput {
  const tag = source.sha256.slice(0, NAME_DIGITS);
  const model = wrappedModel(frame, `brr-tip-${tag}.ldr`);
  const wrapper = `brr-tip-${tag}-${orientation}.ldr`;
  const stem = source.name.replace(EXTENSION, "");
  const turned = orientationOfIndex(orientation);
  const lines = [
    `0 FILE ${wrapper}`,
    `0 ${source.name}, tipped to orientation ${orientation}`,
    `0 Name: ${wrapper}`,
    partFrameLine(INHERITED_COLOUR, model.name, { ...turned, offset: AT_ITS_ORIGIN }),
    ...model.lines,
    "",
  ];
  return {
    name: `${stem} (tipped).ldr`,
    bytes: new TextEncoder().encode(lines.join("\n")),
  };
}
