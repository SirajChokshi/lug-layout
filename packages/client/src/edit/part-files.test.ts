import type { AssembledFileText, ChosenFileText } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import type { ChosenFile } from "./chosen-files.ts";
import { withPartFiles } from "./part-files.ts";

function chosen(name: string): ChosenFile {
  return { name, read: () => Promise.resolve(new TextEncoder().encode(`0 ${name}\n`)) };
}

function answering(answer: ReadonlyArray<AssembledFileText> | Error) {
  const asked: Array<ReadonlyArray<ChosenFileText>> = [];
  const assemblePartFiles = async (files: ReadonlyArray<ChosenFileText>) => {
    asked.push(files);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { asked, assemblePartFiles };
}

const FILES: ReadonlyArray<ChosenFile> = [
  chosen("station.io"),
  { name: "moved.dat", read: () => Promise.reject(new Error("moved")) },
  chosen("hut.ldr"),
  chosen("printed.dat"),
];

it("imports what the compiler made of the chosen files, keeps the rest in place, and doesn't assemble a retried file again", async () => {
  const compiler = answering([{ from: 0, text: "0 FILE hut.ldr\n" }]);
  const files = await withPartFiles(FILES, compiler);

  expect(compiler.asked).toEqual([
    [
      { name: "hut.ldr", text: "0 hut.ldr\n", part: false },
      { name: "printed.dat", text: "0 printed.dat\n", part: true },
    ],
  ]);
  expect(files.map(({ name }) => name)).toEqual(["station.io", "moved.dat", "hut.ldr"]);
  expect(new TextDecoder().decode(await files[2]?.read())).toBe("0 FILE hut.ldr\n");

  const lone = await withPartFiles(
    [chosen("printed.dat")],
    answering([{ from: 0, text: "0 FILE printed.ldr\n" }]),
  );
  expect(await withPartFiles(lone, answering(new Error("asked again")))).toBe(lone);
});

it("leaves the chosen files as they are when the compiler can't be reached, so each import says why", async () => {
  expect(await withPartFiles(FILES, answering(new Error("offline")))).toBe(FILES);
});

it("reads a part file saved as Windows-1252 or UTF-16, as older LDraw tools write them, into the text its author typed", async () => {
  const legacy = Uint8Array.of(0x30, 0x20, 0x43, 0x61, 0x66, 0xe9, 0x0a);
  const wide = Uint8Array.of(0xff, 0xfe, 0x30, 0x00, 0x20, 0x00, 0xc9, 0x00, 0x0a, 0x00);
  const compiler = answering([]);
  await withPartFiles(
    [
      { name: "cafe.dat", read: () => Promise.resolve(legacy) },
      { name: "wide.dat", read: () => Promise.resolve(wide) },
    ],
    compiler,
  );

  expect(compiler.asked[0]?.map(({ text }) => text)).toEqual(["0 Caf\u00e9\n", "0 \u00c9\n"]);
});
