const SHARED_RADIX = 36;
const MOST_SHARED = SHARED_RADIX - 1;
const SEPARATOR = "\n";

function sharedLength(a: string, b: string): number {
  const most = Math.min(a.length, b.length, MOST_SHARED);
  let shared = 0;
  while (shared < most && a[shared] === b[shared]) shared++;
  return shared;
}

export function packSortedPaths(paths: ReadonlyArray<string>): string {
  return paths
    .map((path, index) => {
      const shared = sharedLength(paths[index - 1] ?? "", path);
      return `${shared.toString(SHARED_RADIX)}${path.slice(shared)}`;
    })
    .join(SEPARATOR);
}

export function unpackSortedPaths(packed: string): ReadonlyArray<string> {
  if (packed === "") return [];
  let previous = "";
  return packed.split(SEPARATOR).map((entry) => {
    previous = `${previous.slice(0, Number.parseInt(entry[0] ?? "", SHARED_RADIX))}${entry.slice(1)}`;
    return previous;
  });
}
