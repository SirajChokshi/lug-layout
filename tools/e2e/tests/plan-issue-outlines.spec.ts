import { test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";
import {
  expectOutlinesDrawnOverRibbon,
  issueOutlinesAcrossRibbon,
  sceneScreenshot,
} from "./plan-issue-crossing.ts";

test("in the 2D plan plan-issue outlines draw over a train's clearance ribbon where they cross: a user's own post in the train-loop's way, off a drawn table", async ({
  page,
}) => {
  const editor = await EditorPage.openStarter(page, "train-loop");
  expectOutlinesDrawnOverRibbon(
    await issueOutlinesAcrossRibbon(page, editor, test.info(), sceneScreenshot),
  );
});
