import type { ILayoutMove, LayoutMoveState } from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { SitePage } from "./site-chrome.tsx";

const EDITOR_AT_OLD_ADDRESS = "?page=app";

function counted(layouts: number): string {
  return layouts === 1 ? "1 layout" : `${layouts} layouts`;
}

function useMove(move: ILayoutMove): LayoutMoveState {
  return useSyncExternalStore(
    (listener) => move.subscribe(listener),
    () => move.state,
  );
}

function MoveStatus({ state }: { readonly state: LayoutMoveState }) {
  switch (state.kind) {
    case "idle":
      return null;
    case "moving":
      return (
        <p role="status">
          Moving your layouts. Keep both tabs open.
          {state.progress !== null && ` ${state.progress.done} of ${state.progress.total} done.`}
        </p>
      );
    case "moved":
      return (
        <p role="status">
          {counted(state.layouts.brought)} moved.
          {state.layouts.alreadyHere > 0 &&
            ` ${counted(state.layouts.alreadyHere)} already at the new address, left as they are there.`}
        </p>
      );
    case "failed":
      return (
        <p role="alert" className="error">
          The move stopped: {state.message} Nothing was removed from the old address, and moving
          again picks up what's missing.
        </p>
      );
    default: {
      const unhandled: never = state;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

interface MovedPageProps {
  readonly move: ILayoutMove;
  readonly newAddress: string;
  readonly disclaimer: string;
}

export function MovedPage({ move, newAddress, disclaimer }: MovedPageProps) {
  const state = useMove(move);
  const [layouts, setLayouts] = useState<number | null>(null);
  useEffect(() => {
    void move.layoutsHere().then(setLayouts, () => setLayouts(null));
  }, [move]);
  const { host } = new URL(newAddress);
  return (
    <SitePage title="New address" disclaimer={disclaimer} editorHref={EDITOR_AT_OLD_ADDRESS}>
      <p className="lead">
        Brick Railroad is now at <a href={newAddress}>{host}</a>.
      </p>
      {layouts !== 0 && (
        <>
          <p>
            {layouts === null ? "Your layouts are" : `You have ${counted(layouts)}`} saved in this
            browser, and the new address can't see them until you move them. They stay here too.
            Close any other Brick Railroad tabs first, so their last changes are saved.
          </p>
          <p>
            <button
              type="button"
              disabled={state.kind === "moving"}
              onClick={() => move.send(newAddress)}
            >
              Move my layouts
            </button>
          </p>
        </>
      )}
      <MoveStatus state={state} />
      <p className="muted">
        You can still <a href={EDITOR_AT_OLD_ADDRESS}>open the editor here</a>, but it no longer
        gets updates.
      </p>
    </SitePage>
  );
}

interface ArrivalsPageProps {
  readonly move: ILayoutMove;
  readonly formerAddress: string;
  readonly disclaimer: string;
}

export function ArrivalsPage({ move, formerAddress, disclaimer }: ArrivalsPageProps) {
  const state = useMove(move);
  useEffect(() => move.receive(formerAddress), [move, formerAddress]);
  return (
    <SitePage title="Move your layouts" disclaimer={disclaimer}>
      {state.kind === "idle" && (
        <p>
          Open <a href={formerAddress}>the old address</a> in the browser that has your layouts and
          choose Move my layouts.
        </p>
      )}
      <MoveStatus state={state} />
      {state.kind === "moved" && (
        <p>
          <a href="./">Open Brick Railroad</a>
        </p>
      )}
    </SitePage>
  );
}
