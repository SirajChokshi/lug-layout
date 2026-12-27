import { afterEach, expect, it, vi } from "vitest";
import { libraryBakePublication } from "../library-bake/publish.ts";
import { libraryConnectorsPublication } from "../library-connectors/publish.ts";
import { sha256Hex } from "../r2.ts";
import { contentAddressedName } from "../publish.ts";
import {
  publicationIndexKey,
  verifyServedPublication,
  type Publication,
} from "./pinned-publication.ts";

const ORIGINAL = "https://pub-3223db7496e940cc821de2e207245b2f.r2.dev/";
const CUSTOM = "https://brickrailroad-parts.chokshi.org/";

afterEach(() => {
  vi.unstubAllGlobals();
});

const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

async function check<TPin>(
  publication: Publication<TPin>,
  makePin: (index: { file: string; sha256: string }) => TPin,
  makeTop: (inner: string, second: string) => unknown,
  baseUrl: string,
  customDown: boolean,
): Promise<{ problems: string[]; requests: string[] }> {
  const objects = new Map<string, Uint8Array>();
  const add = (file: string, bytes: Uint8Array): string => {
    const name = contentAddressedName(file, sha256Hex(bytes));
    objects.set(`${publication.prefix}/${name}`, bytes);
    return name;
  };
  const good = add("good.json", encode({ good: true }));
  const missing = add("missing.json", encode({ missing: true }));
  const corrupt = add("corrupt.json", encode({ corrupt: true }));
  const inner = add("inner.json", encode({ parts: { good, missing, corrupt } }));
  const second = add("second.json", encode({ parts: {} }));
  const top = encode(makeTop(inner, second));
  const pin = makePin({ file: publication.indexFile, sha256: sha256Hex(top) });
  objects.set(publicationIndexKey(publication, pin), top);
  objects.delete(`${publication.prefix}/${missing}`);
  objects.set(`${publication.prefix}/${corrupt}`, encode({ corrupt: false }));

  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.href);
    if (customDown && url.origin === new URL(CUSTOM).origin) {
      return new Response(null, { status: 403 });
    }
    const bytes = objects.get(decodeURIComponent(url.pathname.slice(1)));
    return bytes === undefined
      ? new Response(null, { status: 404 })
      : new Response(new Uint8Array(bytes));
  });
  const reader = publication.verification?.read(baseUrl);
  if (reader === undefined) throw new Error("verification reader is missing");
  const problems = await verifyServedPublication(publication, reader, pin, "all");
  expect(problems).toEqual(
    [
      `${publication.prefix}/${corrupt} differs from its content address`,
      `${publication.prefix}/${missing} is not served`,
    ].toSorted(),
  );
  return { problems, requests };
}

it.each([
  { baseUrl: ORIGINAL, customDown: false },
  { baseUrl: ORIGINAL, customDown: true },
  { baseUrl: "http://127.0.0.1:8080/", customDown: false },
])(
  "verifies both libraries and reports missing and corrupted files from $baseUrl (custom domain down: $customDown)",
  async ({ baseUrl, customDown }) => {
    const bake = await check(
      libraryBakePublication,
      (index) => ({ index, parts: 3, records: 3, failed: 0 }),
      (inner) => ({ buckets: [inner] }),
      baseUrl,
      customDown,
    );
    const connectors = await check(
      libraryConnectorsPublication,
      (index) => ({
        index,
        parts: 3,
        records: { connectivity: 3, connectors: 0 },
        faces: { connectivity: 0, connectors: 0 },
        partsWithPieces: 0,
      }),
      (inner, second) => ({ connectivity: { file: inner }, connectors: { file: second } }),
      baseUrl,
      customDown,
    );
    for (const result of [bake, connectors]) {
      const origins = [...new Set(result.requests.map((url) => new URL(url).origin))].toSorted();
      const expected =
        baseUrl === ORIGINAL
          ? [new URL(ORIGINAL).origin, new URL(CUSTOM).origin].toSorted()
          : [new URL(baseUrl).origin];
      expect(origins).toEqual(expected);
    }
  },
);
