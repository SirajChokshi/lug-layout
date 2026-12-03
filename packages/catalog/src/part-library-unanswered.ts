const BUSY_STATUSES: ReadonlySet<number> = new Set([429, 503]);

function unansweredText(part: string, status: number | null): string {
  if (status === null) return `the part library didn't answer for ${part}`;
  return BUSY_STATUSES.has(status)
    ? `the part library is busy and didn't send ${part}`
    : `the part library answered with an error (HTTP ${status}) for ${part}`;
}

export class PartLibraryUnanswered extends Error {
  readonly part: string;
  readonly status: number | null;

  constructor(path: string, cause?: unknown, status: number | null = null) {
    const part = path.slice(path.lastIndexOf("/") + 1);
    super(unansweredText(part, status), { cause });
    this.part = part;
    this.status = status;
  }

  get busy(): boolean {
    return this.status !== null && BUSY_STATUSES.has(this.status);
  }
}
