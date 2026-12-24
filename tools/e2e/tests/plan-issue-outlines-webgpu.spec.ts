import { EditorPage } from "./editor-page.ts";
import {
  expectOutlinesDrawnOverRibbon,
  issueOutlinesAcrossRibbon,
  presentedWebGpuFrame,
  readPresentedWebGpuFrames,
  WEBGPU_ROW_ALIGNMENT,
} from "./plan-issue-crossing.ts";
import { requireWebGpu, webGpuTest as test } from "./webgpu-test.ts";

test("on WebGPU, in the 2D plan plan-issue outlines draw over a train's clearance ribbon where they cross, read from the presented frame: a user's own post in the train-loop's way, off a drawn table", async ({
  page,
}) => {
  await page.context().addInitScript(readPresentedWebGpuFrames, WEBGPU_ROW_ALIGNMENT);
  const editor = await EditorPage.openStarter(page, "train-loop", "webgpu");
  await requireWebGpu(editor);
  expectOutlinesDrawnOverRibbon(
    await issueOutlinesAcrossRibbon(page, editor, test.info(), presentedWebGpuFrame),
  );
});
