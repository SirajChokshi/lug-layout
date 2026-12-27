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

const BUSY_STATUSES: ReadonlySet<number> = new Set([429, 503]);

function isBusy(status: number | null): boolean {
  return status !== null && BUSY_STATUSES.has(status);
}

export class PartLibraryUnserved extends Error {
  readonly part: string;
  readonly status: number | null;

  constructor(path: string, cause?: unknown, status: number | null = null) {
    const part = partFileName(path);
    super(
      isBusy(status)
        ? `the part library is busy and didn't send ${part}`
        : `the part library didn't serve ${part}`,
      { cause },
    );
    this.part = part;
    this.status = status;
  }

  get busy(): boolean {
    return isBusy(this.status);
  }
}

const LDRAW_ID_PREFIX = "ldraw:";

function partLabel(part: string, title: string): string {
  const number = part.startsWith(LDRAW_ID_PREFIX) ? part.slice(LDRAW_ID_PREFIX.length) : part;
  return title === "" ? number : `${number} ${title}`;
}

export class BundlePartUnloaded extends Error {
  readonly part: string;
  readonly label: string;
  readonly title: string;

  constructor(part: string, title: string, cause?: unknown) {
    const label = partLabel(part, title);
    super(`the part bundle didn't send the mesh of ${label}`, { cause });
    this.part = part;
    this.label = label;
    this.title = title;
  }
}
