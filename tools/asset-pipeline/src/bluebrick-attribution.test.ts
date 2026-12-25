import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { renderBlueBrickAttribution } from "./bluebrick-attribution.ts";
it("a map that no longer matches its published bytes, or isn't listed, is refused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "brr-bluebrick-"));
  try {
    const published = "<Map />";
    const sources = {
      maps: [
        {
          file: "published.bbm",
          sha256: createHash("sha256").update(published).digest("hex"),
          author: "a",
          license: "MIT",
          licenseText: null,
          source: "https://example.org/published.bbm",
        },
      ],
    };
    await writeFile(join(directory, "sources.json"), JSON.stringify(sources));
    await writeFile(join(directory, "published.bbm"), published);
    await expect(renderBlueBrickAttribution(directory, ".")).resolves.toContain("published.bbm");

    await writeFile(join(directory, "published.bbm"), "<Map></Map>");
    await expect(renderBlueBrickAttribution(directory, ".")).rejects.toThrow(
      `not the ${sources.maps[0]?.sha256 ?? ""}`,
    );

    await writeFile(join(directory, "published.bbm"), published);
    await writeFile(join(directory, "stray.bbm"), published);
    await expect(renderBlueBrickAttribution(directory, ".")).rejects.toThrow(
      "doesn't list stray.bbm",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
