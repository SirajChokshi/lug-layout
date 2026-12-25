import { LINK_SILENCE_LIMIT_MS } from "@brr/client";
import { useCallback, useEffect, useState } from "react";
import type * as DeferredPanelsModule from "./deferred-panels.ts";

export type DeferredPanels = typeof DeferredPanelsModule;

export type DeferredPanelsLoad =
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly panels: DeferredPanels }
  | { readonly status: "failed" }
  | { readonly status: "reload" };

export type DeferredPanelsStatus = Exclude<DeferredPanelsLoad["status"], "loaded">;

const LOADING: DeferredPanelsLoad = { status: "loading" };
const FAILED: DeferredPanelsLoad = { status: "failed" };
const RELOAD: DeferredPanelsLoad = { status: "reload" };

function unlessSettled(next: DeferredPanelsLoad) {
  return (shown: DeferredPanelsLoad): DeferredPanelsLoad =>
    shown.status === "loaded" || shown.status === "reload" ? shown : next;
}

async function downloaded(url: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  await response.arrayBuffer();
}

export function useDeferredPanels(
  editorStarting: boolean,
  chunkUrl: string | undefined,
): readonly [DeferredPanelsLoad, () => void] {
  const [load, setLoad] = useState<DeferredPanelsLoad>(LOADING);
  const [wanted, setWanted] = useState(!editorStarting);
  if (!wanted && !editorStarting) setWanted(true);
  const start = useCallback(
    (onFailure: DeferredPanelsLoad) => {
      const chunk = chunkUrl === undefined ? Promise.resolve() : downloaded(chunkUrl);
      chunk
        .then(() => import("./deferred-panels.ts"))
        .then(
          (panels) => setLoad({ status: "loaded", panels }),
          () => setLoad(unlessSettled(onFailure)),
        );
    },
    [chunkUrl],
  );
  const retry = useCallback(() => {
    setLoad(unlessSettled(LOADING));
    start(RELOAD);
  }, [start]);
  useEffect(() => {
    if (wanted) start(FAILED);
  }, [start, wanted]);
  useEffect(() => {
    if (!wanted || load.status !== "loading") return;
    const giveUp = setTimeout(() => setLoad(unlessSettled(RELOAD)), LINK_SILENCE_LIMIT_MS);
    return () => clearTimeout(giveUp);
  }, [load.status, wanted]);
  useEffect(() => {
    if (load.status !== "failed") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [load.status, retry]);
  return [load, retry];
}
