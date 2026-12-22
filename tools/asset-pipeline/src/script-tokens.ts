export type ScriptTokenKind =
  | "identifier"
  | "number"
  | "string"
  | "template"
  | "regex"
  | "punctuator";

export interface ScriptToken {
  readonly kind: ScriptTokenKind;
  readonly text: string;
  readonly line: number;
  readonly afterExpression: boolean;
  readonly beforeExpression: boolean;
}

const KEYWORDS_BEFORE_EXPRESSION = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);
const CLOSERS = new Set([")", "]", "}"]);
const IDENTIFIER_START = /[A-Za-z_$#]/u;
const IDENTIFIER_PART = /[\w$]/u;
const DIGIT = /\d/u;
const NUMBER_PART = /[\w.]/u;
const WHITESPACE = /\s/u;
const REGEX_FLAG = /[a-z]/u;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", "0": "\0" };

function unescaped(raw: string): string {
  return raw.replaceAll(/\\(.)/gsu, (_, character: string) => ESCAPES[character] ?? character);
}

function regexMayStart(previous: ScriptToken | undefined): boolean {
  if (previous === undefined) return true;
  switch (previous.kind) {
    case "identifier":
      return KEYWORDS_BEFORE_EXPRESSION.has(previous.text);
    case "punctuator":
      return !CLOSERS.has(previous.text);
    case "template":
      return previous.beforeExpression;
    case "number":
    case "string":
    case "regex":
      return false;
    default: {
      const unknown: never = previous.kind;
      throw new Error(`unknown token kind ${String(unknown)}`);
    }
  }
}

export function scriptTokens(path: string, source: string): ScriptToken[] {
  const tokens: ScriptToken[] = [];
  const openExpressions: number[] = [];
  let index = 0;
  let line = 1;

  function push(
    kind: ScriptTokenKind,
    text: string,
    startLine: number,
    around: { readonly after?: boolean; readonly before?: boolean } = {},
  ): void {
    tokens.push({
      kind,
      text,
      line: startLine,
      afterExpression: around.after ?? false,
      beforeExpression: around.before ?? false,
    });
  }

  function unterminated(what: string, startLine: number): Error {
    return new Error(`${path}:${startLine} has an unterminated ${what}`);
  }

  function readTemplate(afterExpression: boolean): void {
    const startLine = line;
    let raw = "";
    while (index < source.length) {
      const character = source[index] ?? "";
      if (character === "\\") {
        raw += source.slice(index, index + 2);
        if (source[index + 1] === "\n") line += 1;
        index += 2;
      } else if (character === "`") {
        index += 1;
        push("template", unescaped(raw), startLine, { after: afterExpression });
        return;
      } else if (character === "$" && source[index + 1] === "{") {
        index += 2;
        openExpressions.push(0);
        push("template", unescaped(raw), startLine, { after: afterExpression, before: true });
        return;
      } else {
        if (character === "\n") line += 1;
        raw += character;
        index += 1;
      }
    }
    throw unterminated("template literal", startLine);
  }

  function readString(quote: string): void {
    const startLine = line;
    let raw = "";
    index += 1;
    while (index < source.length) {
      const character = source[index] ?? "";
      if (character === "\\") {
        raw += source.slice(index, index + 2);
        if (source[index + 1] === "\n") line += 1;
        index += 2;
      } else if (character === quote) {
        index += 1;
        push("string", unescaped(raw), startLine);
        return;
      } else if (character === "\n") {
        throw unterminated("string", startLine);
      } else {
        raw += character;
        index += 1;
      }
    }
    throw unterminated("string", startLine);
  }

  function readRegex(): boolean {
    let end = index + 1;
    let inClass = false;
    while (end < source.length) {
      const character = source[end] ?? "";
      if (character === "\n") return false;
      if (character === "\\") end += 2;
      else {
        if (character === "[") inClass = true;
        else if (character === "]") inClass = false;
        else if (character === "/" && !inClass) break;
        end += 1;
      }
    }
    if (end >= source.length) return false;
    end += 1;
    while (end < source.length && REGEX_FLAG.test(source[end] ?? "")) end += 1;
    push("regex", source.slice(index, end), line);
    index = end;
    return true;
  }

  function readWhile(pattern: RegExp): string {
    const start = index;
    while (index < source.length && pattern.test(source[index] ?? "")) index += 1;
    return source.slice(start, index);
  }

  while (index < source.length) {
    const character = source[index] ?? "";
    const next = source[index + 1];
    if (character === "\n") {
      line += 1;
      index += 1;
    } else if (WHITESPACE.test(character)) {
      index += 1;
    } else if (character === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
    } else if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) throw unterminated("block comment", line);
      for (const skipped of source.slice(index, end)) if (skipped === "\n") line += 1;
      index = end + 2;
    } else if (character === '"' || character === "'") {
      readString(character);
    } else if (character === "`") {
      index += 1;
      readTemplate(false);
    } else if (character === "}" && openExpressions.at(-1) === 0) {
      openExpressions.pop();
      index += 1;
      readTemplate(true);
    } else if (IDENTIFIER_START.test(character)) {
      index += 1;
      push("identifier", character + readWhile(IDENTIFIER_PART), line);
    } else if (DIGIT.test(character)) {
      push("number", readWhile(NUMBER_PART), line);
    } else if (character === "/" && regexMayStart(tokens.at(-1)) && readRegex()) {
      continue;
    } else {
      const depth = openExpressions.length - 1;
      if (character === "{" && depth >= 0)
        openExpressions[depth] = (openExpressions[depth] ?? 0) + 1;
      if (character === "}" && depth >= 0)
        openExpressions[depth] = (openExpressions[depth] ?? 0) - 1;
      push("punctuator", character, line);
      index += 1;
    }
  }
  if (openExpressions.length > 0) throw unterminated("template literal", line);
  return tokens;
}
