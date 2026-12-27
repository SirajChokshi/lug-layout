import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { RecordedIdentification } from "@brr/schema/bundle";
import type { ImportedFile } from "@brr/schema/world";
import type { ModelFileInput } from "./world-session.ts";
import { wrappedModel } from "./wrapped-model.ts";

interface FrameSourceFile {
  readonly name: string;
  readonly text: string;
}

export interface FrameSource {
  readonly text: string;
  readonly customFiles: ReadonlyArray<FrameSourceFile>;
}

const EXTENSION = /\.[^.]*$/u;
const IDENTITY_ROTATION = "1 0 0 0 1 0 0 0 1";
const INHERITED_COLOUR = 16;
export const FRAME_ORIGIN_META = "0 !BRR FRAME ORIGIN";
const NAME_DIGITS = 16;
const WRAPPER_PLACEMENTS = 1;

function ldu(sixteenths: number): string {
  return String(sixteenths / SIXTEENTHS_PER_LDU + 0);
}

export function identificationInFrameVariant(
  identification: RecordedIdentification,
): RecordedIdentification {
  return {
    ...identification,
    line: identification.line.map((line, row) =>
      identification.lineKind[row] === "placement" ? line + WRAPPER_PLACEMENTS : line,
    ),
  };
}

export function frameVariantFile(
  source: ImportedFile,
  frame: FrameSource,
  offsetSixteenths: ArrayLike<number>,
): ModelFileInput {
  const x = offsetSixteenths[0] ?? 0;
  const y = offsetSixteenths[1] ?? 0;
  const z = offsetSixteenths[2] ?? 0;
  const tag = source.sha256.slice(0, NAME_DIGITS);
  const model = wrappedModel(frame, `brr-frame-${tag}.ldr`);
  const wrapper = `brr-frame-${tag}-${x}_${y}_${z}.ldr`;
  const stem = source.name.replace(EXTENSION, "");
  const offset = `${ldu(x)} ${ldu(y)} ${ldu(z)}`;
  const lines = [
    `0 FILE ${wrapper}`,
    `0 ${source.name}, ${offset} LDU from its own origin`,
    `0 Name: ${wrapper}`,
    FRAME_ORIGIN_META,
    `1 ${INHERITED_COLOUR} ${ldu(x)} ${ldu(-y)} ${ldu(-z)} ${IDENTITY_ROTATION} ${model.name}`,
    ...model.lines,
    "",
  ];
  return {
    name: `${stem} at ${offset}.ldr`,
    bytes: new TextEncoder().encode(lines.join("\n")),
  };
}
