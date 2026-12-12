import { readFile } from "node:fs/promises";
import { BlueBrickAliasFile } from "@brr/schema/bluebrick";
import { decode, decodedOrThrow } from "@brr/schema/decode";

export async function readBlueBrickAliases(path: string): Promise<BlueBrickAliasFile> {
  return decodedOrThrow(decode(BlueBrickAliasFile, JSON.parse(await readFile(path, "utf8"))), path);
}

export function blueBrickParts(
  file: BlueBrickAliasFile,
  bricklinkParts: Readonly<Record<string, ReadonlyArray<string>>>,
  trackParts: ReadonlySet<string>,
): Record<string, string> {
  const problems = file.aliases.flatMap((alias) => {
    const named = bricklinkParts[alias.bricklink] ?? [];
    return [
      ...(trackParts.has(alias.part)
        ? []
        : [`${alias.id}: ${alias.part} isn't in the track catalog`]),
      ...(named.includes(alias.part)
        ? []
        : [
            `${alias.id}: the crosswalk maps BrickLink ${alias.bricklink} to ${named.length === 0 ? "nothing" : named.join(", ")}, not ${alias.part}`,
          ]),
    ];
  });
  if (problems.length > 0) {
    throw new Error(`bluebrick-aliases.json: ${problems.join("; ")}`);
  }
  return Object.fromEntries(file.aliases.map((alias) => [alias.id, alias.part]));
}
