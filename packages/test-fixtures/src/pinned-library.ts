import { readFile } from "node:fs/promises";

const HTTP_NOT_FOUND = 404;

export async function pinnedText(roots: ReadonlyArray<URL>, path: string): Promise<string | null> {
  for (const root of roots) {
    const text = await readFile(new URL(path, root), "utf8").catch(() => null);
    if (text !== null) return text;
  }
  return null;
}

export function pinnedMirror(...roots: ReadonlyArray<URL>): (url: string) => Promise<Response> {
  return async (url) => {
    const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
    const text = path === undefined ? null : await pinnedText(roots, path);
    return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
  };
}
