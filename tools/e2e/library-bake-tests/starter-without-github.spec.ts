import { expect, test } from "@playwright/test";
import { STARTER_VIEWPORT, walkEveryStarter } from "../tests/starter-walk.ts";

const LDRAW_LIBRARY = "https://raw.githubusercontent.com/**";

test.use({ viewport: STARTER_VIEWPORT });

test("every starter opens without asking GitHub for a library file", async ({ page }) => {
  const asked: string[] = [];
  await page.context().route(LDRAW_LIBRARY, (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.abort("failed");
  });
  await walkEveryStarter(page);
  expect(asked).toEqual([]);
});
