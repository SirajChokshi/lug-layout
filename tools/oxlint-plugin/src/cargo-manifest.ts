export interface ManifestTable {
  readonly name: string;
  readonly array: boolean;
  readonly body: string;
}

const TABLE_HEADER = /^[ \t]*(\[\[?)[ \t]*([A-Za-z0-9_.-]+)[ \t]*(\]\]?)[ \t]*$/;
const LONG_QUOTES: ReadonlyArray<string> = ['"""', "'''"];
const BASIC_QUOTE = '"';
const LITERAL_QUOTE = "'";
const ESCAPE = "\\";
const COMMENT = "#";
const LONG_STRING_PLACEHOLDER = '""';

function closingIndex(text: string, from: number, quote: string): number {
  let index = from;
  while (index < text.length && !text.startsWith(quote, index)) {
    if (quote.length === 1 && text[index] === "\n") return index;
    index += quote.startsWith(BASIC_QUOTE) && text[index] === ESCAPE ? 2 : 1;
  }
  return index;
}

function withoutCommentsOrLongStrings(text: string): string {
  let kept = "";
  let index = 0;
  while (index < text.length) {
    const long = LONG_QUOTES.find((quote) => text.startsWith(quote, index));
    const character = text[index] ?? "";
    if (long !== undefined) {
      kept += LONG_STRING_PLACEHOLDER;
      index = closingIndex(text, index + long.length, long) + long.length;
    } else if (character === BASIC_QUOTE || character === LITERAL_QUOTE) {
      const end = closingIndex(text, index + 1, character);
      kept += text.slice(index, end + 1);
      index = end + 1;
    } else if (character === COMMENT) {
      const newline = text.indexOf("\n", index);
      index = newline === -1 ? text.length : newline;
    } else {
      kept += character;
      index += 1;
    }
  }
  return kept;
}

export function manifestTables(text: string): ReadonlyArray<ManifestTable> {
  const tables: Array<{ name: string; array: boolean; lines: Array<string> }> = [
    { name: "", array: false, lines: [] },
  ];
  for (const line of withoutCommentsOrLongStrings(text).split("\n")) {
    const [, open, name, close] = TABLE_HEADER.exec(line) ?? [];
    if (name !== undefined && open?.length === close?.length) {
      tables.push({ name, array: open === "[[", lines: [] });
    } else {
      tables.at(-1)?.lines.push(line);
    }
  }
  return tables.map(({ name, array, lines }) => ({ name, array, body: lines.join("\n") }));
}

function keyPattern(key: string, value: string): RegExp {
  return new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*${value}`, "m");
}

export function stringValue(table: ManifestTable, key: string): string | null {
  return keyPattern(key, String.raw`"([^"\\\n]*)"[ \t]*$`).exec(table.body)?.[1] ?? null;
}

export function stringArray(table: ManifestTable, key: string): ReadonlyArray<string> {
  const items = keyPattern(key, String.raw`\[([^\]]*)\]`).exec(table.body)?.[1] ?? "";
  return [...items.matchAll(/"([^"\\\n]*)"/g)].map(([, item = ""]) => item);
}

export function isFalse(table: ManifestTable, key: string): boolean {
  return keyPattern(key, String.raw`false[ \t]*$`).test(table.body);
}
