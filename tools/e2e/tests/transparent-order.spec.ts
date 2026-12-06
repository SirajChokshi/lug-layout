import { test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";
import { expectSunkStudTinted, placeStackAndReadColours } from "./transparent-stack.ts";

test("a stud sunk into the transparent brick stacked on it shows through that brick tinted by it, because transparent parts blend back to front with their own studs, in a user's own file", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const colours = await placeStackAndReadColours(
    page,
    editor,
    test.info().outputPath("trans-stack.png"),
  );
  expectSunkStudTinted(colours);
});
