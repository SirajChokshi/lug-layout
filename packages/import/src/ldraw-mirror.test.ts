import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import { expect, it } from "vitest";
import { LdrawMirror, type FetchFunction } from "./ldraw-mirror.ts";
import type { ILibraryListing } from "./library-listing.ts";

const SOURCE = {
  repo: "kulits/ldraw-parts",
  commit: "c70360d1c588be894997b2168c61909bc8058c4d",
  root: "ldraw",
};
const LIBRARY_PATH = "kulits/ldraw-parts/c70360d1c588be894997b2168c61909bc8058c4d/ldraw";

it.each([
  {
    name: "below the configured library URL",
    baseUrl: "https://library.example.org/",
    path: "parts/3001.dat",
    expected: `https://library.example.org/${LIBRARY_PATH}/parts/3001.dat`,
  },
  {
    name: "from the GitHub raw mirror when no library URL is configured",
    baseUrl: undefined,
    path: "parts/3001.dat",
    expected: `https://raw.githubusercontent.com/${LIBRARY_PATH}/parts/3001.dat`,
  },
  {
    name: "whose names hold URL delimiters, such as box3#8p.dat",
    baseUrl: "https://library.example.org",
    path: "p/box3#8p.dat",
    expected: `https://library.example.org/${LIBRARY_PATH}/p/box3%238p.dat`,
  },
])("fetches library files $name", async ({ baseUrl, path, expected }) => {
  const requested: string[] = [];
  const fetchUrl: FetchFunction = async (url) => {
    requested.push(url);
    return new Response("0 Brick 2 x 4\n");
  };

  const text = await new LdrawMirror(SOURCE, fetchUrl, baseUrl).file(path);

  expect(requested).toEqual([expected]);
  expect(text).toBe("0 Brick 2 x 4\n");
});

function listing(
  files: ReadonlyArray<string>,
  texts: ReadonlyMap<string, string> = new Map(),
): ILibraryListing {
  return { read: async () => ({ source: SOURCE, files: new Set(files), texts }) };
}

function libraryPathOf(url: string): string {
  return url.slice(url.indexOf(LIBRARY_PATH) + LIBRARY_PATH.length + 1);
}

it("with the library's listing, fetches only the listed path of each reference, and finds what the library doesn't have absent without asking", async () => {
  const requested: string[] = [];
  const fetchUrl: FetchFunction = async (url) => {
    requested.push(libraryPathOf(url));
    return new Response("0 a library file\n");
  };
  const mirror = new LdrawMirror(
    SOURCE,
    fetchUrl,
    undefined,
    listing(["p/stud.dat", "parts/3001.dat", "parts/s/3001s01.dat"]),
  );

  const probe = await mirror.probe(
    [
      "parts/stud.dat",
      "p/stud.dat",
      "parts/3001.dat",
      "p/3001.dat",
      "parts/s/3001s01.dat",
      "p/s/3001s01.dat",
      "parts/my-own-brick.dat",
      "p/my-own-brick.dat",
    ],
    2,
  );

  expect({
    requested: requested.toSorted(),
    found: [...probe.found.keys()].toSorted(),
    absent: probe.absent.toSorted(),
  }).toEqual({
    requested: ["p/stud.dat", "parts/3001.dat", "parts/s/3001s01.dat"],
    found: ["p/stud.dat", "parts/3001.dat", "parts/s/3001s01.dat"],
    absent: ["p/my-own-brick.dat", "parts/my-own-brick.dat", "parts/stud.dat"],
  });
});

function answering(status: number): FetchFunction {
  return async () => new Response(status === 200 ? "0 Brick 2 x 4\n" : null, { status });
}

function outcome(mirror: LdrawMirror): Promise<string> {
  return mirror.file("parts/3001.dat").then(
    () => "read",
    (error: unknown) => {
      if (error instanceof PartLibraryUnserved) return `unserved ${error.part}`;
      if (error instanceof PartLibraryUnanswered) return `unanswered ${error.part}`;
      throw error;
    },
  );
}

it("takes a listed file the mirror doesn't serve as the library failing, and a listing it can't read as no answer", async () => {
  const unreadable: ILibraryListing = {
    read: () => Promise.reject(new Error("GET standard/library-files.json failed with 503")),
  };

  expect(
    await Promise.all([
      outcome(new LdrawMirror(SOURCE, answering(404), undefined, listing(["parts/3001.dat"]))),
      outcome(new LdrawMirror(SOURCE, answering(503), undefined, listing(["parts/3001.dat"]))),
      outcome(new LdrawMirror(SOURCE, answering(200), undefined, unreadable)),
    ]),
  ).toEqual(["unserved 3001.dat", "unserved 3001.dat", "unanswered 3001.dat"]);
});

it("reads a file the listing ships without asking the library, so it opens while the library is down", async () => {
  const shipped = listing(["p/stud.dat", "parts/3001.dat"], new Map([["p/stud.dat", "0 Stud\n"]]));
  const mirror = new LdrawMirror(SOURCE, answering(503), undefined, shipped);

  expect(await mirror.file("p/stud.dat")).toBe("0 Stud\n");
  expect(await outcome(mirror)).toBe("unserved 3001.dat");
});

it("reads a library file it has kept without asking the library again, by its commit, and never keeps a failed read", async () => {
  const held = new Map<string, Uint8Array>();
  const cache = {
    get: async (key: string) => held.get(key),
    put: async (key: string, bytes: Uint8Array) => void held.set(key, bytes),
  };
  let status = 503;
  let requests = 0;
  const fetchUrl: FetchFunction = async () => {
    requests++;
    return new Response("0 Stud\n", { status });
  };
  const mirror = (commit: string) =>
    new LdrawMirror({ ...SOURCE, commit }, fetchUrl, undefined, null, cache);

  await expect(mirror("one").file("p/stud.dat")).rejects.toBeInstanceOf(PartLibraryUnserved);
  status = 200;
  const texts = [
    await mirror("one").file("p/stud.dat"),
    await mirror("one").file("p/stud.dat"),
    await mirror("two").file("p/stud.dat"),
  ];

  expect({ texts, requests }).toEqual({ texts: ["0 Stud\n", "0 Stud\n", "0 Stud\n"], requests: 3 });
});

it.each([
  "parts/../../../../another/repo/main/3001.dat",
  "../3001.dat",
  "parts/./3001.dat",
  "parts//3001.dat",
  "/parts/3001.dat",
])(
  "finds %s absent without asking, because a library file's path never leaves the pinned library",
  async (path) => {
    const requested: string[] = [];
    const fetchUrl: FetchFunction = async (url) => {
      requested.push(url);
      return new Response("0 A file from somewhere else\n");
    };
    const mirror = new LdrawMirror(SOURCE, fetchUrl);

    expect(await mirror.file(path)).toBeUndefined();
    expect(await mirror.probe([path], 1)).toEqual({ found: new Map(), absent: [path] });
    expect(requested).toEqual([]);
  },
);
