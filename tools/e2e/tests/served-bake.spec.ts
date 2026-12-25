import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "@playwright/test";
import { fetchOrAbort } from "./served-bake.ts";

const LOOPBACK = "127.0.0.1";
const unanswered: Server[] = [];

async function serverThatNeverAnswers(): Promise<{
  readonly url: string;
  readonly asked: Promise<void>;
}> {
  const server = createServer();
  unanswered.push(server);
  const asked = new Promise<void>((resolve) => {
    server.once("request", () => resolve());
  });
  await new Promise<void>((resolve) => {
    server.listen(0, LOOPBACK, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://${LOOPBACK}:${port}/held-download`, asked };
}

test.afterAll(() => {
  for (const server of unanswered) {
    server.closeAllConnections();
    server.close();
  }
});

test("a download the proxy is still fetching when the test ends doesn't fail the test", async ({
  page,
}) => {
  const { url, asked } = await serverThatNeverAnswers();
  await page.context().route(url, async (route) => {
    const response = await fetchOrAbort(route);
    if (response !== null) await route.fulfill({ response });
  });
  await page.goto("about:blank");
  await page.evaluate((held) => {
    void fetch(held).catch(() => null);
  }, url);
  await asked;
});
