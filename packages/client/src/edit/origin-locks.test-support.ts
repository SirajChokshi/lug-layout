interface LockRequestOptions {
  readonly ifAvailable?: boolean;
  readonly signal?: AbortSignal;
}

type GrantedCallback = (lock: { readonly name: string } | null) => unknown;

interface WaitingRequest {
  readonly name: string;
  readonly grant: () => void;
}

export class OriginLocks {
  private readonly held = new Set<string>();
  private readonly waiting: WaitingRequest[] = [];

  request(name: string, options: LockRequestOptions, callback: GrantedCallback): Promise<unknown> {
    if (options.ifAvailable) {
      return this.free(name) ? this.granted(name, callback) : Promise.resolve(callback(null));
    }
    return new Promise((resolve, reject) => {
      const request: WaitingRequest = { name, grant: () => resolve(this.granted(name, callback)) };
      options.signal?.addEventListener("abort", () => {
        const at = this.waiting.indexOf(request);
        if (at < 0) return;
        this.waiting.splice(at, 1);
        reject(new DOMException("the lock request was aborted", "AbortError"));
      });
      this.waiting.push(request);
      this.grantNext(name);
    });
  }

  private free(name: string): boolean {
    return !this.held.has(name) && !this.waiting.some((request) => request.name === name);
  }

  private async granted(name: string, callback: GrantedCallback): Promise<unknown> {
    this.held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.held.delete(name);
      this.grantNext(name);
    }
  }

  private grantNext(name: string): void {
    if (this.held.has(name)) return;
    const at = this.waiting.findIndex((request) => request.name === name);
    if (at < 0) return;
    const [next] = this.waiting.splice(at, 1);
    next?.grant();
  }
}
