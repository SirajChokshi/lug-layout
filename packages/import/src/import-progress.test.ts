import { expect, it } from "vitest";
import { countingFetch, PartFileCount } from "./import-progress.ts";

const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;

it("counts a file as asked for when its request starts and as resolved once its body has arrived, and passes a bodiless answer through", async () => {
  const counts: string[] = [];
  const files = new PartFileCount((resolved, total) => counts.push(`${resolved} of ${total}`));
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const fetchUrl = countingFetch(
    async (url) =>
      url.endsWith("empty")
        ? new Response(null, { status: HTTP_NO_CONTENT })
        : new Response(readable, { status: HTTP_OK, headers: { "content-type": "text/plain" } }),
    () => files,
  );

  const pending = fetchUrl("https://library.test/index.json");
  await Promise.resolve();
  const whileDownloading = [...counts];
  await writer.write(new TextEncoder().encode("0 Name: 3001.dat"));
  await writer.close();
  const response = await pending;
  const empty = await fetchUrl("https://library.test/empty");

  expect({
    whileDownloading,
    counts,
    text: await response.text(),
    contentType: response.headers.get("content-type"),
    empty: empty.status,
  }).toEqual({
    whileDownloading: ["0 of 1"],
    counts: ["0 of 1", "1 of 1", "1 of 2", "2 of 2"],
    text: "0 Name: 3001.dat",
    contentType: "text/plain",
    empty: HTTP_NO_CONTENT,
  });
});
