import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { renderHandEditedWorldsAttribution } from "./hand-edited-worlds-attribution.ts";

function sha256(bytes: string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

it("lists every world its sources name, each starter by the name in the starter's own manifest, and refuses a world that's unlisted or no longer matches", async () => {
  const repo = await mkdtemp(join(tmpdir(), "brr-hand-edited-worlds-"));
  try {
    for (const { starter, name } of [
      { starter: "loop", name: "Tiny loop" },
      { starter: "yard", name: "Tiny yard" },
    ]) {
      await mkdir(join(repo, "starters", starter), { recursive: true });
      await writeFile(
        join(repo, "starters", starter, "manifest.json"),
        JSON.stringify({ format: "brr.world", name }),
      );
    }
    await mkdir(join(repo, "worlds"));
    const world = (file: string, from: string, bytes: string) => ({
      file,
      from,
      edited: `${file} with one placement renamed`,
      sha256: sha256(bytes),
    });
    const sources = { madeBy: "a tester", worlds: [world("a.brr.zip", "starters/loop", "a")] };
    const writeSources = () =>
      writeFile(join(repo, "worlds", "sources.json"), JSON.stringify(sources));
    await writeFile(join(repo, "worlds", "a.brr.zip"), "a");
    await writeSources();
    const one = await renderHandEditedWorldsAttribution(repo, "worlds");

    sources.worlds.push(world("b.brr.zip", "starters/yard", "b"));
    await writeFile(join(repo, "worlds", "b.brr.zip"), "b");
    await writeSources();
    const two = await renderHandEditedWorldsAttribution(repo, "worlds");

    expect({ one: one.split("\n"), two: two.split("\n") }).toEqual({
      one: [
        "## Hand-edited worlds",
        "",
        "World archives a tester made by exporting this repository's own Tiny loop starter (`starters/loop`) and editing its manifest and shards, to open worlds that name parts, track, trains or numbers this app's catalog lacks. They hold no third-party content and are under this repository's terms.",
        "",
        "| File | What was edited | SHA-256 |",
        "|---|---|---|",
        `| \`worlds/a.brr.zip\` | a.brr.zip with one placement renamed | \`${sha256("a")}\` |`,
        "",
      ],
      two: [
        "## Hand-edited worlds",
        "",
        "World archives a tester made by exporting this repository's own Tiny loop starter (`starters/loop`) and Tiny yard starter (`starters/yard`) and editing its manifest and shards, to open worlds that name parts, track, trains or numbers this app's catalog lacks. They hold no third-party content and are under this repository's terms.",
        "",
        "| File | What was edited | SHA-256 |",
        "|---|---|---|",
        `| \`worlds/a.brr.zip\` | a.brr.zip with one placement renamed | \`${sha256("a")}\` |`,
        `| \`worlds/b.brr.zip\` | b.brr.zip with one placement renamed | \`${sha256("b")}\` |`,
        "",
      ],
    });

    await writeFile(join(repo, "worlds", "b.brr.zip"), "b, edited again");
    await expect(renderHandEditedWorldsAttribution(repo, "worlds")).rejects.toThrow(
      `not the ${sha256("b")} sources.json records`,
    );

    await writeFile(join(repo, "worlds", "b.brr.zip"), "b");
    await writeFile(join(repo, "worlds", "c.brr.zip"), "c");
    await expect(renderHandEditedWorldsAttribution(repo, "worlds")).rejects.toThrow(
      "doesn't list c.brr.zip",
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
