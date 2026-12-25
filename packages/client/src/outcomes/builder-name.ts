const FILE_EXTENSION = /\.(?:ldr|mpd|io|dat|l3b)$/iu;
const DIMENSION = /(?<=\d)\s+x\s+(?=\d)/gu;
const UNDERSCORES = /_+/gu;
const SPACES = /\s+/gu;
const KEPT_NAMES = 1024;

const named = new Map<string, string>();

export function builderName(label: string): string {
  const known = named.get(label);
  if (known !== undefined) return known;
  const name = label
    .trim()
    .replace(FILE_EXTENSION, "")
    .replace(UNDERSCORES, " ")
    .replace(DIMENSION, " × ")
    .replace(SPACES, " ")
    .trim();
  if (named.size >= KEPT_NAMES) named.clear();
  named.set(label, name);
  return name;
}

export function partTitle(partId: string, title: string): string {
  return builderName(`${partId.replace("ldraw:", "")} ${title}`);
}
