import { INDEXED_DB } from "@brr/storage";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { withFolderModels } from "../edit/chosen-files.ts";
import { CLUB_LIBRARY } from "../tokens.ts";
import type { ClubFolderFile, IClubLibrary } from "./club-library.ts";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function ldraw(name: string, author: string, lines: ReadonlyArray<string>): string {
  return [`0 ${name}`, `0 Name: ${name}`, `0 Author: ${author}`, ...lines, ""].join("\n");
}

const BASE = ldraw("module-base.ldr", "Club Standard", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]);
const ROOF = ldraw("roof.ldr", "Alice Moreno", ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat"]);
const SHED = ldraw("shed.ldr", "Alice Moreno", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 ..\\Shared\\module-base.ldr",
  "1 4 0 -32 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 0 -56 0 1 0 0 0 1 0 0 0 1 roof.ldr",
]);

function folder(files: Readonly<Record<string, string>>): ReadonlyArray<ClubFolderFile> {
  return Object.entries(files).map(([path, text]) => ({
    path,
    read: () => Promise.resolve(encode(text)),
  }));
}

async function openApp(browser: IDBFactory): Promise<IClubLibrary> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(INDEXED_DB).toConstantValue(browser);
  const club = container.get(CLUB_LIBRARY);
  await club.load();
  return club;
}

function sections(text: string): ReadonlyArray<string> {
  return [...text.matchAll(/^0 FILE (.+)$/gmu)].map((match) => (match[1] ?? "").toLowerCase());
}

it("opens a club folder as its members' models, each built with the submodels its folder keeps beside it, and keeps them across a reload", async () => {
  const browser = new IDBFactory();
  const club = await openApp(browser);
  await club.open(
    "Club Library",
    folder({
      "Alice/shed.ldr": SHED,
      "Alice/roof.ldr": ROOF,
      "Shared/module-base.ldr": BASE,
      "Shared/notes.txt": "bring the crane",
      "Yards/siding.brr.zip": "kit",
    }),
  );

  const reads: string[] = [];
  const get = IDBObjectStore.prototype.get;
  const getAll = IDBObjectStore.prototype.getAll;
  IDBObjectStore.prototype.get = function (this: IDBObjectStore, key) {
    reads.push(`get ${this.name}`);
    return get.call(this, key);
  };
  IDBObjectStore.prototype.getAll = function (this: IDBObjectStore, ...args) {
    reads.push(`getAll ${this.name}`);
    return getAll.apply(this, args);
  };
  const reloaded = await openApp(browser);
  const atStart = [...reads];
  await reloaded.pick("Shared/module-base.ldr");
  IDBObjectStore.prototype.get = get;
  IDBObjectStore.prototype.getAll = getAll;
  expect(atStart.filter((read) => read.endsWith(" files"))).toEqual([]);
  expect(reads.filter((read) => read.endsWith(" files"))).toEqual(["get files"]);
  expect(reloaded.view().folder).toBe("Club Library");
  expect(reloaded.view().items.map(({ path, kind, author }) => ({ path, kind, author }))).toEqual([
    { path: "Alice/roof.ldr", kind: "model", author: "Alice Moreno" },
    { path: "Alice/shed.ldr", kind: "model", author: "Alice Moreno" },
    { path: "Shared/module-base.ldr", kind: "model", author: "Club Standard" },
    { path: "Yards/siding.brr.zip", kind: "kit", author: null },
  ]);
  const shed = decode((await reloaded.pick("Alice/shed.ldr"))?.bytes ?? new Uint8Array());
  expect(shed.startsWith(SHED)).toBe(true);
  expect(sections(shed)).toEqual(["..\\shared\\module-base.ldr", "roof.ldr"]);
  expect(shed).toContain("3811.dat");
  expect(shed).toContain("3031.dat");
  expect(decode((await reloaded.pick("Shared/module-base.ldr"))?.bytes ?? new Uint8Array())).toBe(
    BASE,
  );
});

it("marks a member's model updated when its folder is read again with a new version of it or of a submodel it uses", async () => {
  const club = await openApp(new IDBFactory());
  const first = {
    "Alice/shed.ldr": SHED,
    "Alice/roof.ldr": ROOF,
    "Shared/module-base.ldr": BASE,
  };
  await club.open("Club Library", folder(first));
  const before = club.view().items.find((item) => item.path === "Alice/shed.ldr");

  await club.open(
    "Club Library",
    folder({ ...first, "Alice/roof.ldr": ROOF.replace("1 15", "1 14") }),
  );
  const after = new Map(club.view().items.map((item) => [item.path, item]));
  expect(after.get("Alice/shed.ldr")?.updated).toBe(true);
  expect(after.get("Alice/shed.ldr")?.sha256).not.toBe(before?.sha256);
  expect(after.get("Shared/module-base.ldr")?.updated).toBe(false);

  await club.pick("Alice/shed.ldr");
  expect(club.view().items.find((item) => item.path === "Alice/shed.ldr")?.updated).toBe(true);
  await club.seen("Alice/shed.ldr");
  expect(club.view().items.find((item) => item.path === "Alice/shed.ldr")?.updated).toBe(false);
});

it("keeps two submodels of one name from different folders apart inside one model", async () => {
  const club = await openApp(new IDBFactory());
  await club.open(
    "Club Library",
    folder({
      "Bob/town.ldr": ldraw("town.ldr", "Bob Baker", [
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 east/house.ldr",
        "1 16 80 0 0 1 0 0 0 1 0 0 0 1 west/house.ldr",
      ]),
      "Bob/east/house.ldr": ldraw("house.ldr", "Bob Baker", [
        "1 15 0 0 0 1 0 0 0 1 0 0 0 1 roof.ldr",
      ]),
      "Bob/east/roof.ldr": ROOF,
      "Bob/west/house.ldr": ldraw("house.ldr", "Bob Baker", [
        "1 15 0 0 0 1 0 0 0 1 0 0 0 1 roof.ldr",
      ]),
      "Bob/west/roof.ldr": ROOF.replace("1 15", "1 1"),
    }),
  );
  const text = decode((await club.pick("Bob/town.ldr"))?.bytes ?? new Uint8Array());
  expect(text.split("0 FILE roof.ldr\n")).toHaveLength(2);
  expect(text).toContain("1 15 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat");
  expect(text).toContain("1 1 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat");
  const renamed = sections(text).filter((name) => name.endsWith("/roof.ldr"));
  expect(renamed).toHaveLength(1);
  expect(text).toContain(`1 15 0 0 0 1 0 0 0 1 0 0 0 1 ${renamed[0] ?? ""}`);
});

it("builds files chosen together with the submodels chosen beside them", async () => {
  const chosen = await withFolderModels(
    folder({ "shed.ldr": SHED, "roof.ldr": ROOF, "module-base.ldr": BASE }).map(
      ({ path, read }) => ({ name: path, read }),
    ),
  );
  const shed = decode((await chosen[0]?.read()) ?? new Uint8Array());
  expect(sections(shed)).toEqual(["..\\shared\\module-base.ldr", "roof.ldr"]);
});

it("links submodels whose names aren't plain ASCII or that start with a byte-order mark", async () => {
  const club = await openApp(new IDBFactory());
  const cafe = ldraw("Caf\u00e9.ldr", "Alice Moreno", ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 terrace.ldr"]);
  await club.open(
    "Club Library",
    folder({
      ["Paris/Caf\u00e9.ldr".normalize("NFD")]: cafe,
      "Paris/terrace.ldr": `\uFEFF${ROOF}`,
      "Paris/Caf\u00e9 annexe.ldr": ldraw("annexe.ldr", "Alice Moreno", [
        "1 15 0 0 0 1 0 0 0 1 0 0 0 1 Caf\u00e9.ldr",
      ]),
    }),
  );
  const annexe = decode((await club.pick("Paris/Caf\u00e9 annexe.ldr"))?.bytes ?? new Uint8Array());
  expect(annexe).toContain("0 FILE Caf\u00e9.ldr");
  expect(annexe).toContain("0 FILE terrace.ldr");
  expect(annexe).not.toContain("\uFEFF");
});
