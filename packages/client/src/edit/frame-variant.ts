import { SIXTEENTHS_PER_LDU } from "@brr/math";
import type { ImportedFile } from "@brr/schema/world";
import type { ModelFileInput } from "./world-session.ts";

const STUDIO_FILE = /\.io$/iu;
const FIRST_FILE = /^[ \t]*0[ \t]+FILE[ \t]+(?<name>\S.*?)[ \t]*$/mu;
const EXTENSION = /\.[^.]*$/u;
const IDENTITY_ROTATION = "1 0 0 0 1 0 0 0 1";
const INHERITED_COLOUR = 16;
const NAME_DIGITS = 16;

function ldu(sixteenths: number): string {
  return String(sixteenths / SIXTEENTHS_PER_LDU + 0);
}

export function frameVariantFile(
  source: ImportedFile,
  offsetSixteenths: ArrayLike<number>,
): ModelFileInput | null {
  if (STUDIO_FILE.test(source.name)) return null;
  const text = new TextDecoder().decode(source.bytes);
  const x = offsetSixteenths[0] ?? 0;
  const y = offsetSixteenths[1] ?? 0;
  const z = offsetSixteenths[2] ?? 0;
  const tag = source.sha256.slice(0, NAME_DIGITS);
  const mainModel = FIRST_FILE.exec(text)?.groups?.["name"];
  const inner = mainModel ?? `brr-frame-${tag}.ldr`;
  const wrapper = `brr-frame-${tag}-${x}_${y}_${z}.ldr`;
  const stem = source.name.replace(EXTENSION, "");
  const offset = `${ldu(x)} ${ldu(y)} ${ldu(z)}`;
  const lines = [
    `0 FILE ${wrapper}`,
    `0 ${stem}, ${offset} LDU from its own origin`,
    `0 Name: ${wrapper}`,
    `1 ${INHERITED_COLOUR} ${ldu(x)} ${ldu(-y)} ${ldu(-z)} ${IDENTITY_ROTATION} ${inner}`,
    ...(mainModel === undefined ? [`0 FILE ${inner}`] : []),
    text.replace(/\n$/u, ""),
    "",
  ];
  return {
    name: `${stem} at ${offset}.ldr`,
    bytes: new TextEncoder().encode(lines.join("\n")),
  };
}
