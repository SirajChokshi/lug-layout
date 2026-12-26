import type { FrameSource } from "./frame-variant.ts";

const FIRST_FILE = /^[ \t]*0[ \t]+FILE[ \t]+(?<name>\S.*?)[ \t]*$/imu;
const DRAWING_LINE = /^[ \t]*[1-5][ \t]/mu;
const TRAILING_NEWLINE = /\r?\n$/u;
const SECTION_END = /^[ \t]*0[ \t]+(?:FILE[ \t]+\S|NOFILE(?!\S))/imu;
const SHAPE_LINE = /^[ \t]*[34][ \t]/mu;
const PART_NAME = /\.dat$/iu;
const ORG_LINE = /^[ \t]*0[ \t]+!LDRAW_ORG[ \t]+(?<kind>\S+).*$/gmu;
const MODEL_KIND = /^(?:unofficial_)*model$/iu;
const MODEL_ORG_LINE = "0 !LDRAW_ORG Model";

interface WrappedModel {
  readonly name: string;
  readonly lines: ReadonlyArray<string>;
}

function section(name: string, text: string): ReadonlyArray<string> {
  return [`0 FILE ${name}`, text.replace(TRAILING_NEWLINE, "")];
}

function readAsModel(name: string, text: string): string {
  const end = text.search(SECTION_END);
  const main = end < 0 ? text : text.slice(0, end);
  const kind = [...main.matchAll(ORG_LINE)].at(-1)?.groups?.["kind"];
  if (kind === undefined) {
    return PART_NAME.test(name) || SHAPE_LINE.test(main) ? `${MODEL_ORG_LINE}\n${text}` : text;
  }
  if (MODEL_KIND.test(kind)) return text;
  return main.replace(ORG_LINE, MODEL_ORG_LINE) + text.slice(main.length);
}

export function wrappedModel(frame: FrameSource, unnamed: string): WrappedModel {
  const first = FIRST_FILE.exec(frame.text);
  const named = first?.groups?.["name"];
  const custom = frame.customFiles.flatMap((file) => section(file.name, file.text));
  if (!first || named === undefined || DRAWING_LINE.test(frame.text.slice(0, first.index))) {
    return {
      name: unnamed,
      lines: [...section(unnamed, readAsModel(unnamed, frame.text)), ...custom],
    };
  }
  const start = frame.text.indexOf("\n", first.index) + 1;
  const model = frame.text.slice(0, start) + readAsModel(named, frame.text.slice(start));
  return { name: named, lines: [model.replace(TRAILING_NEWLINE, ""), ...custom] };
}
