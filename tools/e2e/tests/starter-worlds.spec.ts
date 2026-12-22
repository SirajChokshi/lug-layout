import { test } from "@playwright/test";
import { STARTER_VIEWPORT, walkEveryStarter } from "./starter-walk.ts";

test.use({ viewport: STARTER_VIEWPORT });

test("a fresh profile opens on the welcome card, and each starter opens as its own world holding exactly its files, its trains standing on the rails, and entering Play either drives a standing train or says why there's nothing to run", async ({
  page,
}) => {
  await walkEveryStarter(page);
});
