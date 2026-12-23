export type ImportProgressListener = (resolved: number, total: number) => void;

export class PartFileCount {
  private total = 0;
  private resolved = 0;

  constructor(private readonly listener?: ImportProgressListener) {}

  asked(references: number): void {
    if (references === 0) return;
    this.total += references;
    this.listener?.(this.resolved, this.total);
  }

  settled(): void {
    this.resolved++;
    this.listener?.(this.resolved, this.total);
  }
}

export const UNCOUNTED_FILES = new PartFileCount();

type FetchUrl = (url: string) => Promise<Response>;

export function countingFetch(fetchUrl: FetchUrl, files: () => PartFileCount): FetchUrl {
  return async (url) => {
    const progress = files();
    progress.asked(1);
    try {
      const response = await fetchUrl(url);
      if (response.body === null) return response;
      const body = await response.arrayBuffer();
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } finally {
      progress.settled();
    }
  };
}
