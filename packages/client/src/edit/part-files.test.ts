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

function utf16(text: string): Uint8Array {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes.set([0xff, 0xfe]);
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at);
    bytes.set([unit & 0xff, unit >> 8], 2 + at * 2);
  }
  return bytes;
}

function latin1(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

it("reads a chosen part file in the encoding its bytes are in, as an imported model file is read: UTF-16 behind a byte-order mark, Windows-1252, and lines ended by a lone carriage return", async () => {
  const brick = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
  const files: ReadonlyArray<ChosenFile> = [
    { name: "wide.dat", read: () => Promise.resolve(utf16(`0 Wide roof\n${brick}\n`)) },
    { name: "legacy.dat", read: () => Promise.resolve(latin1(`0 J\u00f6rg's roof\n${brick}\n`)) },
    { name: "classic.dat", read: () => Promise.resolve(latin1(`0 Classic roof\r${brick}\r`)) },
  ];
  const compiler = answering([]);
  await withPartFiles(files, compiler);

  expect(compiler.asked[0]?.map(({ text }) => text)).toEqual([
    `0 Wide roof\n${brick}\n`,
    `0 J\u00f6rg's roof\n${brick}\n`,
    `0 Classic roof\n${brick}\n`,
  ]);
});
