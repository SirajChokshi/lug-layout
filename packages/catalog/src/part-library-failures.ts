function partFileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export class PartLibraryUnanswered extends Error {
  readonly part: string;

  constructor(path: string, cause?: unknown) {
    const part = partFileName(path);
    super(`the part library didn't answer for ${part}`, { cause });
    this.part = part;
  }
}

export class PartLibraryUnserved extends Error {
  readonly part: string;

  constructor(path: string, cause?: unknown) {
    const part = partFileName(path);
    super(`the part library didn't serve ${part}`, { cause });
    this.part = part;
  }
}
