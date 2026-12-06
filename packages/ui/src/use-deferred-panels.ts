import { useCallback, useEffect, useState } from "react";
import type * as DeferredPanelsModule from "./deferred-panels.ts";

export type DeferredPanels = typeof DeferredPanelsModule;

export type DeferredPanelsLoad =
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly panels: DeferredPanels }
  | { readonly status: "failed" };

export type DeferredPanelsStatus = Exclude<DeferredPanelsLoad["status"], "loaded">;

const LOADING: DeferredPanelsLoad = { status: "loading" };
const FAILED: DeferredPanelsLoad = { status: "failed" };

function unlessLoaded(next: DeferredPanelsLoad) {
  return (shown: DeferredPanelsLoad): DeferredPanelsLoad =>
    shown.status === "loaded" ? shown : next;
}

export function useDeferredPanels(): readonly [DeferredPanelsLoad, () => void] {
  const [load, setLoad] = useState<DeferredPanelsLoad>(LOADING);
  const start = useCallback(() => {
    import("./deferred-panels.ts").then(
      (panels) => setLoad({ status: "loaded", panels }),
      () => setLoad(unlessLoaded(FAILED)),
    );
  }, []);
  const retry = useCallback(() => {
    setLoad(unlessLoaded(LOADING));
    start();
  }, [start]);
  useEffect(start, [start]);
  useEffect(() => {
    if (load.status !== "failed") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [load.status, retry]);
  return [load, retry];
}
