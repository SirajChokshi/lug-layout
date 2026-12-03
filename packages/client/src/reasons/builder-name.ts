const FILE_EXTENSION = /\.(?:ldr|mpd|io|dat|l3b)$/iu;
const DIMENSION = /(\d)\s+x\s+(\d)/gu;
const UNDERSCORES = /_+/gu;
const SPACES = /\s+/gu;

export function builderName(label: string): string {
  return label
    .trim()
    .replace(FILE_EXTENSION, "")
    .replace(UNDERSCORES, " ")
    .replace(DIMENSION, "$1 × $2")
    .replace(SPACES, " ")
    .trim();
}
