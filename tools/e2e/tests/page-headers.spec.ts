import { expect, test } from "@playwright/test";

const LIGHT_PAGE = "/?page=about";
const ANOTHER_SITE = "https://elsewhere.example/";
const FRAMING_PAGE = "/a-page-that-frames-the-app";
const BROKEN_PICTURE = "data:image/png;base64,AAAA";

test("the page runs no script or inline handler written into it, and sends nothing to a site it doesn't load from", async ({
  page,
}) => {
  await page.route(ANOTHER_SITE, (route) =>
    route.fulfill({ body: "taken", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto(LIGHT_PAGE);

  const planted = await page.evaluate(
    async ({ anotherSite, brokenPicture }) => {
      const script = document.createElement("script");
      script.textContent = "document.body.dataset.ran = 'script'";
      document.body.append(script);
      const picture = document.createElement("img");
      picture.setAttribute("onerror", "document.body.dataset.ran = 'handler'");
      const failed = new Promise((resolve) => picture.addEventListener("error", resolve));
      picture.src = brokenPicture;
      document.body.append(picture);
      await failed;
      const sent = await fetch(anotherSite).then(
        (response) => response.text(),
        () => null,
      );
      return { ran: document.body.dataset["ran"] ?? null, sent };
    },
    { anotherSite: ANOTHER_SITE, brokenPicture: BROKEN_PICTURE },
  );

  expect(planted).toEqual({ ran: null, sent: null });
});

test("the app refuses to be shown inside another page's frame", async ({ page }) => {
  await page.route(`**${FRAMING_PAGE}`, (route) =>
    route.fulfill({ contentType: "text/html", body: `<iframe src="${LIGHT_PAGE}"></iframe>` }),
  );
  await page.goto(FRAMING_PAGE);

  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(page.frameLocator("iframe").locator("#root")).toHaveCount(0);
});
