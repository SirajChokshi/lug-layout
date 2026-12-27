import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { test, type APIResponse, type Page, type Route } from "@playwright/test";
import { fetchOrAbort, unlessClosed } from "./served-bake.ts";

const LOOPBACK = "127.0.0.1";
const DISPOSAL_POLL_MS = 20;
const running: Server[] = [];

async function serverOf(answer: RequestListener): Promise<{
  readonly url: string;
  readonly asked: Promise<void>;
}> {
  const server = createServer(answer);
  running.push(server);
  const asked = new Promise<void>((resolve) => {
    server.once("request", () => resolve());
  });
  await new Promise<void>((resolve) => {
    server.listen(0, LOOPBACK, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://${LOOPBACK}:${port}/held-download`, asked };
}

async function download(page: Page, url: string): Promise<void> {
  await page.goto("about:blank");
  await page.evaluate((held) => {
    void fetch(held).catch(() => null);
  }, url);
}

async function untilDisposed(response: APIResponse): Promise<void> {
  const readable = async (): Promise<boolean> =>
    response.body().then(
      () => true,
      () => false,
    );
  while (await readable()) await delay(DISPOSAL_POLL_MS);
}

test.afterAll(() => {
  for (const server of running) {
    server.closeAllConnections();
    server.close();
  }
});

test("a download the proxy is still fetching when the test ends doesn't fail the test", async ({
  page,
}) => {
  const { url, asked } = await serverOf(() => undefined);
  await page.context().route(url, (route) =>
    unlessClosed(async () => {
      await route.fulfill({ response: await fetchOrAbort(route) });
    }),
  );
  await download(page, url);
  await asked;
});

test("a download the proxy has fetched but not handed over when the test ends doesn't fail the test", async ({
  page,
}) => {
  const { url } = await serverOf((_, response) => {
    response.end("fetched");
  });
  const fetched = Promise.withResolvers<void>();
  const handOverOnceDisposed = async (route: Route): Promise<void> => {
    const response = await fetchOrAbort(route);
    fetched.resolve();
    await untilDisposed(response);
    await route.fulfill({ response });
  };
  await page.context().route(url, (route) => unlessClosed(() => handOverOnceDisposed(route)));
  await download(page, url);
  await fetched.promise;
});
