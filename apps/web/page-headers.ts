export const HEADERS_FILE = "_headers";
export const POLICY_SLOT = "%CONTENT_SECURITY_POLICY%";
export const PINNED_FILES_ORIGIN = "https://raw.githubusercontent.com";
export const THIS_MACHINE = "http://127.0.0.1:*";

const HASH = "SHA-256";
const HEADERS_LINE_LIMIT = 2000;
const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>(?<code>[\s\S]*?)<\/script>/giu;
const ABSOLUTE_HTTP_URL = /^https?:\/\//u;
const HEADER_LINE = /^\s+(?<name>[^\s:]+):\s*(?<value>.+)$/u;
const SPLAT = "*";

export interface PageReach {
  readonly inlineScripts: ReadonlyArray<string>;
  readonly inlineHandlers: ReadonlyArray<string>;
  readonly fetched: ReadonlyArray<string>;
  readonly pictured: ReadonlyArray<string>;
}

export interface HeaderRule {
  readonly prefix: string;
  readonly exact: boolean;
  readonly headers: ReadonlyArray<readonly [name: string, value: string]>;
}

async function hashSource(code: string): Promise<string> {
  const digest = await crypto.subtle.digest(HASH, new TextEncoder().encode(code));
  return `'sha256-${btoa(String.fromCodePoint(...new Uint8Array(digest)))}'`;
}

function hashSources(codes: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
  return Promise.all(codes.map(hashSource));
}

function distinct(sources: ReadonlyArray<string>): ReadonlyArray<string> {
  return [...new Set(sources)].toSorted();
}

export function originsOf(urls: ReadonlyArray<string | undefined>): ReadonlyArray<string> {
  return urls
    .filter((url): url is string => url !== undefined && ABSOLUTE_HTTP_URL.test(url))
    .map((url) => new URL(url).origin);
}

export function inlineScriptsOf(html: string): ReadonlyArray<string> {
  return [...html.matchAll(INLINE_SCRIPT)].map((match) => match.groups?.["code"] ?? "");
}

export async function contentSecurityPolicy(reach: PageReach): Promise<string> {
  const directives: ReadonlyArray<ReadonlyArray<string>> = [
    ["default-src", "'none'"],
    ["script-src", "'self'", "'wasm-unsafe-eval'", ...(await hashSources(reach.inlineScripts))],
    ["script-src-attr", "'unsafe-hashes'", ...(await hashSources(reach.inlineHandlers))],
    ["style-src", "'self'", "'unsafe-inline'"],
    ["img-src", "'self'", "data:", "blob:", ...distinct(reach.pictured)],
    ["connect-src", "'self'", ...distinct(reach.fetched)],
    ["worker-src", "'self'"],
    ["base-uri", "'none'"],
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
  ];
  return directives.map((directive) => directive.join(" ")).join("; ");
}

export function servedHeaders(template: string, policy: string): string {
  if (!template.includes(POLICY_SLOT)) {
    throw new Error(`${HEADERS_FILE} needs ${POLICY_SLOT} as its Content-Security-Policy`);
  }
  const served = template.replace(POLICY_SLOT, () => policy);
  const long = served.split("\n").find((line) => line.length > HEADERS_LINE_LIMIT);
  if (long !== undefined) {
    throw new Error(
      `Cloudflare reads at most ${HEADERS_LINE_LIMIT} characters of a ${HEADERS_FILE} line, and this one has ${long.length}: ${long}`,
    );
  }
  return served;
}

export function headerRulesOf(served: string): ReadonlyArray<HeaderRule> {
  const rules: { prefix: string; exact: boolean; headers: [string, string][] }[] = [];
  for (const line of served.split("\n")) {
    if (line.trim() === "") continue;
    const header = HEADER_LINE.exec(line)?.groups;
    const rule = rules.at(-1);
    if (header !== undefined && rule !== undefined) {
      rule.headers.push([header["name"] ?? "", header["value"] ?? ""]);
      continue;
    }
    const path = line.trim();
    const prefix = path.endsWith(SPLAT) ? path.slice(0, -SPLAT.length) : path;
    if (line !== path || !path.startsWith("/") || prefix.includes(SPLAT) || path.includes(":")) {
      throw new Error(
        `${HEADERS_FILE} may only hold paths that end in at most one ${SPLAT}, each followed by indented headers, so the preview serves what Cloudflare would: ${line}`,
      );
    }
    rules.push({ prefix, exact: prefix === path, headers: [] });
  }
  return rules;
}

export function headersFor(
  rules: ReadonlyArray<HeaderRule>,
  pathname: string,
): ReadonlyMap<string, string> {
  const headers = new Map<string, string>();
  for (const rule of rules) {
    if (rule.exact ? pathname !== rule.prefix : !pathname.startsWith(rule.prefix)) continue;
    for (const [name, value] of rule.headers) {
      const earlier = headers.get(name);
      headers.set(name, earlier === undefined ? value : `${earlier}, ${value}`);
    }
  }
  return headers;
}
