export class PartLibraryUnanswered extends Error {
  readonly part: string;

  constructor(path: string, cause?: unknown) {
    const part = path.slice(path.lastIndexOf("/") + 1);
    super(`the part library didn't answer for ${part}`, { cause });
    this.part = part;
  }
}
