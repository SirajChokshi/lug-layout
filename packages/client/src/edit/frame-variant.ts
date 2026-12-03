import { IDENTITY_ORIENTATION, orientationRows, type Orientation } from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { ImportedFile } from "@brr/schema/world";
import type { ModelFileInput } from "./world-session.ts";

export interface FrameSourceFile {
  readonly name: string;
  readonly text: string;
}

export interface FrameSource {
  readonly text: string;
  readonly customFiles: ReadonlyArray<FrameSourceFile>;
}

const FIRST_FILE = /^[ \t]*0[ \t]+FILE[ \t]+(?<name>\S.*?)[ \t]*$/mu;
const EXTENSION = /\.[^.]*$/u;
const TRAILING_NEWLINE = /\r?\n$/u;
const LDRAW_AXIS_SIGNS = [1, -1, -1] as const;
const AXIS_NAMES = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"] as const;
const INHERITED_COLOUR = 16;
const NAME_DIGITS = 16;

function ldu(sixteenths: number): string {
  return String(sixteenths / SIXTEENTHS_PER_LDU + 0);
}

function ldrawRotation(turn: Orientation): string {
  return orientationRows(turn)
    .flatMap((row, r) =>
      row.map((entry, c) => entry * (LDRAW_AXIS_SIGNS[r] ?? 1) * (LDRAW_AXIS_SIGNS[c] ?? 1) + 0),
    )
    .join(" ");
}

function tiltName(turn: Orientation): string {
  if (turn === IDENTITY_ORIENTATION) return "";
  return ` with X to ${AXIS_NAMES[turn.x] ?? ""} and Y to ${AXIS_NAMES[turn.y] ?? ""}`;
}

function section(name: string, text: string): ReadonlyArray<string> {
  return [`0 FILE ${name}`, text.replace(TRAILING_NEWLINE, "")];
}

export function frameVariantFile(
  source: ImportedFile,
  frame: FrameSource,
  offsetSixteenths: ArrayLike<number>,
  turn: Orientation = IDENTITY_ORIENTATION,
): ModelFileInput {
  const x = offsetSixteenths[0] ?? 0;
  const y = offsetSixteenths[1] ?? 0;
  const z = offsetSixteenths[2] ?? 0;
  const tag = source.sha256.slice(0, NAME_DIGITS);
  const mainModel = FIRST_FILE.exec(frame.text)?.groups?.["name"];
  const inner = mainModel ?? `brr-frame-${tag}.ldr`;
  const turned = turn === IDENTITY_ORIENTATION ? "" : `-o${turn.index}`;
  const wrapper = `brr-frame-${tag}${turned}-${x}_${y}_${z}.ldr`;
  const stem = source.name.replace(EXTENSION, "");
  const offset = `${ldu(x)} ${ldu(y)} ${ldu(z)}`;
  const lines = [
    `0 FILE ${wrapper}`,
    `0 ${source.name}${tiltName(turn)}, ${offset} LDU from its own origin`,
    `0 Name: ${wrapper}`,
    `1 ${INHERITED_COLOUR} ${ldu(x)} ${ldu(-y)} ${ldu(-z)} ${ldrawRotation(turn)} ${inner}`,
    ...(mainModel === undefined
      ? section(inner, frame.text)
      : [frame.text.replace(TRAILING_NEWLINE, "")]),
    ...frame.customFiles.flatMap((file) => section(file.name, file.text)),
    "",
  ];
  return {
    name: `${stem}${tiltName(turn)} at ${offset}.ldr`,
    bytes: new TextEncoder().encode(lines.join("\n")),
  };
}
