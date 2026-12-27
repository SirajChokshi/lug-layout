import { AssetStalledError } from "@brr/catalog";
import { expect, it } from "vitest";
import { errorText } from "./error-text.ts";

const STALLED = new AssetStalledError("https://parts.example/assets/manifest-1a2b.json", 55_000);

it.each<[string, unknown, string]>([
  [
    "a download that went silent",
    STALLED,
    "the download stopped; check your connection and try again",
  ],
  [
    "one named by what it was for",
    new Error(`6064b.ldr: ${STALLED.message}`),
    "6064b.ldr: the download stopped; check your connection and try again",
  ],
  [
    "a request the browser refused",
    new TypeError("Failed to fetch"),
    "the connection failed; check it and try again",
  ],
  ["any other error", new Error("the file is empty."), "the file is empty"],
])("tells a builder about %s without its address", (_, error, said) => {
  expect(errorText(error)).toBe(said);
});
