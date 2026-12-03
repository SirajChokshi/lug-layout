import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { tarGz } from "./catalog/tar-gz.test-support.ts";
import { readLibraryFiles } from "./library-files.ts";

const SOURCE = {
  kind: "github-mirror" as const,
  repo: "owner/library",
  commit: "c0ffee",
  root: "ldraw",
};
const TOP = "library-c0ffee";

let directory: string | null = null;

afterEach(async () => {
  if (directory !== null) await rm(directory, { recursive: true, force: true });
  directory = null;
});

it("lists every .dat file under parts/ and p/ of the library's root, sorted and relative to it, and nothing else", async () => {
  directory = await mkdtemp(join(tmpdir(), "library-files-"));
  const archive = join(directory, "library.tar.gz");
  await writeFile(
    archive,
    tarGz({
      [`${TOP}/ldraw/parts/3001.dat`]: "0 Brick 2 x 4",
      [`${TOP}/ldraw/parts/s/3001s01.dat`]: "0 ~Brick 2 x 4 without Front Face",
      [`${TOP}/ldraw/p/stud.dat`]: "0 Stud",
      [`${TOP}/ldraw/p/8/stud.dat`]: "0 Stud",
      [`${TOP}/ldraw/parts/3001.png`]: "not LDraw",
      [`${TOP}/ldraw/models/car.dat`]: "0 Car",
      [`${TOP}/ldraw/LDConfig.ldr`]: "0 LDraw colours",
      [`${TOP}/other/parts/3002.dat`]: "0 Brick 2 x 3",
    }),
  );

  expect(await readLibraryFiles(archive, SOURCE)).toEqual({
    format: 1,
    source: SOURCE,
    files: ["p/8/stud.dat", "p/stud.dat", "parts/3001.dat", "parts/s/3001s01.dat"],
  });
});
