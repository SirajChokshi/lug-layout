import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { LIBRARY_BAKE_PIN } from "../library-bake/assemble.ts";
import { LIBRARY_CONNECTORS_PIN } from "../library-connectors/assemble.ts";
import { SHADOW_LIBRARY_PIN } from "../shadow-library/assemble.ts";

const TOOL_ROOT = join(import.meta.dirname, "..", "..");

it.each([
  ["library-bake", LIBRARY_BAKE_PIN],
  ["library-connectors", LIBRARY_CONNECTORS_PIN],
  ["shadow-library", SHADOW_LIBRARY_PIN],
])("routes %s's served command to its committed pin's index", async (name, pinPath) => {
  const { index } = JSON.parse(await readFile(join(TOOL_ROOT, "..", "..", pinPath), "utf8"));
  const requested: string[] = [];
  const server = createServer((request, response) => {
    requested.push(`${request.method} ${request.url}`);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [`src/${name}/cli.ts`, "served"],
      {
        cwd: TOOL_ROOT,
        env: { ...process.env, PART_BUNDLE_BASE_URL: `${baseUrl}/`, GITHUB_OUTPUT: "" },
      },
    );
    const indexPath = `/${name}/${name}.${index.sha256.slice(0, 16)}.json`;
    expect(requested).toEqual([`HEAD ${indexPath}`]);
    expect(stdout).toBe(`${baseUrl}${indexPath}: served\n`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
