import { INDEXED_DB, OWNED_PARTS_REPOSITORY } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { OWNED_PARTS } from "../tokens.ts";
import type { IOwnedParts, TextFile } from "./owned-parts-service.ts";

const OWNED_CSV = "Part,Color,Quantity\n3001,4,6\nnot a row\n";

function csvFile(name: string, text: string): TextFile {
  return { name, text: async () => text };
}

function appOn(browser: IDBFactory): Container {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(INDEXED_DB).toConstantValue(browser);
  return container;
}

async function openApp(browser: IDBFactory): Promise<IOwnedParts> {
  const owned = appOn(browser).get(OWNED_PARTS);
  await owned.load();
  return owned;
}

it("keeps imported parts across a reload, with the rows it couldn't read, and forgets them once cleared", async () => {
  const browser = new IDBFactory();
  const first = await openApp(browser);
  expect(first.view()).toEqual({ loaded: true, owned: null, problem: null });

  await first.importFile(csvFile("mine.csv", OWNED_CSV));
  const reloaded = await openApp(browser);

  expect(reloaded.view()).toEqual({
    loaded: true,
    problem: null,
    owned: {
      name: "mine.csv",
      parts: [{ part: "3001", color: 4, quantity: 6 }],
      total: 6,
      rejected: [{ line: 3, text: "not a row" }],
    },
  });

  await reloaded.clear();
  expect((await openApp(browser)).view().owned).toBeNull();
});

it("keeps the parts it has, saved and shown, when a file without the three columns is imported", async () => {
  const browser = new IDBFactory();
  const owned = await openApp(browser);
  await owned.importFile(csvFile("mine.csv", OWNED_CSV));

  await owned.importFile(csvFile("other.csv", "id,qty\n3001,1\n"));

  expect(owned.view()).toMatchObject({
    owned: { name: "mine.csv" },
    problem: "other.csv: the first row must name the columns Part, Color and Quantity",
  });
  expect((await openApp(browser)).view().owned?.name).toBe("mine.csv");
});

it("names a file the browser can't read any more and keeps the parts it has", async () => {
  const owned = await openApp(new IDBFactory());
  await owned.importFile(csvFile("mine.csv", OWNED_CSV));
  const gone = new DOMException("A requested file or directory could not be found.");

  await owned.importFile({ name: "moved.csv", text: () => Promise.reject(gone) });

  expect(owned.view()).toMatchObject({
    owned: { name: "mine.csv" },
    problem: "moved.csv couldn't be read: check it's still on this device, then try again",
  });
});

it("reads the saved parts the next time the panel opens, after a read that failed", async () => {
  const browser = new IDBFactory();
  await (await openApp(browser)).importFile(csvFile("mine.csv", OWNED_CSV));
  const app = appOn(browser);
  vi.spyOn(app.get(OWNED_PARTS_REPOSITORY), "read").mockRejectedValueOnce(
    new DOMException("The database couldn't be opened.", "UnknownError"),
  );
  const owned = app.get(OWNED_PARTS);

  await owned.load();
  expect(owned.view()).toEqual({
    loaded: true,
    owned: null,
    problem: "The database couldn't be opened.",
  });

  await owned.load();
  expect(owned.view()).toMatchObject({ owned: { name: "mine.csv", total: 6 }, problem: null });
});
