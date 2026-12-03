import { expect, it } from "vitest";
import { byCodePoints } from "./code-point-order.ts";

function byUtf8Bytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

it("orders strings as their UTF-8 bytes compare, as libuv's directory listing and Rust's string order do", () => {
  const names = [
    "parts/3039pch.dat",
    "parts/3039pci.dat",
    "parts/3039ph.dat",
    "Readme.txt",
    "p/stud.dat",
    "CASE0.dat",
    "case0.dat",
    "case0",
    "a_b",
    "aB",
    "a-b",
    "ä",
    "z",
    "\u{ffff}",
    "\u{1f682}",
    "\u{e000}",
    "",
  ];

  expect(names.toSorted(byCodePoints)).toEqual(names.toSorted(byUtf8Bytes));
});
