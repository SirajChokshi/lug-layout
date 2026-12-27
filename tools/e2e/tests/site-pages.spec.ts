import { expect, test, type Page } from "@playwright/test";

function headerHeight(page: Page): Promise<number> {
  return page
    .locator(".site-header")
    .evaluate((header) => Math.round(header.getBoundingClientRect().height));
}

test("the Credits page, longer than the window, keeps its header as tall as the About page's", async ({
  page,
}) => {
  await page.goto("/?page=about");
  await expect(page.getByRole("heading", { name: "Trademarks" })).toBeVisible();
  const about = await headerHeight(page);
  await page.goto("/?page=credits");
  await expect(page.locator("#credit-counts")).toBeVisible();
  expect(await headerHeight(page)).toBe(about);
});
