import { readdirSync } from "node:fs";
import { join } from "node:path";

export const HARNESS_ROOTS = ["src/held-out", "src/show-world"] as const;
export const HARNESS_SUFFIX = ".harness.ts";

export const HELD_OUT_PARTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  builds: [
    "src/held-out/editor-pairs.harness.ts",
    "src/held-out/headless-editor.harness.ts",
    "src/held-out/held-out.harness.ts",
    "src/held-out/real-elements.harness.ts",
    "src/held-out/seam-predictions.harness.ts",
    "src/show-world/show-world.harness.ts",
  ],
  trains: ["src/held-out/trains/trains.harness.ts"],
};

export function harnessFilesOnDisk(packageRoot: string): ReadonlyArray<string> {
  return HARNESS_ROOTS.flatMap((root) =>
    readdirSync(join(packageRoot, root), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(HARNESS_SUFFIX))
      .map((file) => `${root}/${file.replaceAll("\\", "/")}`),
  ).toSorted();
}

export function partProblems(
  parts: Readonly<Record<string, ReadonlyArray<string>>>,
  onDisk: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const problems: string[] = [];
  const names = Object.keys(parts);
  if (names.length === 0) problems.push("the held-out run has no parts");
  for (const name of names) {
    if ((parts[name] ?? []).length === 0) problems.push(`part ${name} runs no harness file`);
  }
  const listed = names.flatMap((name) => (parts[name] ?? []).map((file) => ({ name, file })));
  for (const file of onDisk) {
    const owners = listed.filter((entry) => entry.file === file).map((entry) => entry.name);
    if (owners.length === 0) problems.push(`${file} belongs to no part`);
    if (owners.length > 1) problems.push(`${file} is listed in ${owners.join(" and ")}`);
  }
  for (const file of new Set(listed.map((entry) => entry.file))) {
    if (!onDisk.includes(file)) problems.push(`${file} is in a part but not on disk`);
  }
  return problems;
}

export function harnessFilesOf(
  part: string | undefined,
  parts: Readonly<Record<string, ReadonlyArray<string>>>,
  onDisk: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const problems = partProblems(parts, onDisk);
  if (problems.length > 0) throw new Error(`the held-out parts are wrong: ${problems.join("; ")}`);
  if (part === undefined || part === "") return onDisk;
  const files = Object.hasOwn(parts, part) ? parts[part] : undefined;
  if (files === undefined) {
    throw new Error(
      `HELD_OUT_PART ${part} is not a part of the held-out run (${Object.keys(parts).join(", ")})`,
    );
  }
  return files;
}
