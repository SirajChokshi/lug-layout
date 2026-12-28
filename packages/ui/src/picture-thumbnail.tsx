import { useEffect, useState } from "react";

const THUMBNAIL_SLOT_PX = 52;
const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 30_000;
const TIMED_RETRIES = 6;

interface Tries {
  readonly made: number;
  readonly failed: boolean;
}

function retryDelayMs(made: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** made, LONGEST_RETRY_MS);
}

function offline(): boolean {
  return globalThis.navigator?.onLine === false;
}

export function PictureThumbnail({ id, url }: { readonly id: string; readonly url: string }) {
  const [tries, setTries] = useState<Tries>({ made: 0, failed: false });
  useEffect(() => {
    if (!tries.failed) return;
    const again = () => setTries(({ made }) => ({ made: made + 1, failed: false }));
    const timer =
      tries.made < TIMED_RETRIES && !offline() ? setTimeout(again, retryDelayMs(tries.made)) : null;
    addEventListener("online", again);
    return () => {
      if (timer !== null) clearTimeout(timer);
      removeEventListener("online", again);
    };
  }, [tries]);
  return (
    <img
      key={tries.made}
      className="palette-thumb"
      src={url}
      alt=""
      width={THUMBNAIL_SLOT_PX}
      height={THUMBNAIL_SLOT_PX}
      loading="lazy"
      decoding="async"
      data-thumb={id}
      onError={() => setTries(({ made }) => ({ made, failed: true }))}
    />
  );
}
