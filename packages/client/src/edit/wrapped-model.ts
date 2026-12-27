import type { FrameSource } from "./frame-variant.ts";

const FIRST_FILE = /^[ \t]*0[ \t]+FILE[ \t]+(?<name>\S.*?)[ \t]*$/imu;
const DRAWING_LINE = /^[ \t]*[1-5][ \t]/mu;
const TRAILING_NEWLINE = /\r?\n$/u;

interface WrappedModel {
  readonly name: string;
  readonly lines: ReadonlyArray<string>;
}

function section(name: string, text: string): ReadonlyArray<string> {
  return [`0 FILE ${name}`, text.replace(TRAILING_NEWLINE, "")];
}

export function wrappedModel(frame: FrameSource, unnamed: string): WrappedModel {
  const first = FIRST_FILE.exec(frame.text);
  const named = first?.groups?.["name"];
  const custom = frame.customFiles.flatMap((file) => section(file.name, file.text));
  if (!first || named === undefined || DRAWING_LINE.test(frame.text.slice(0, first.index))) {
    return { name: unnamed, lines: [...section(unnamed, frame.text), ...custom] };
  }
  return { name: named, lines: [frame.text.replace(TRAILING_NEWLINE, ""), ...custom] };
}
