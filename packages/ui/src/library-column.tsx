import type { IPanelLayout } from "@brr/client";
import type { ReactNode } from "react";
import { Icon } from "./icons/icon.tsx";
import { usePanelLayout } from "./use-panel-layout.ts";
import { LIBRARY_ID } from "./skip-links.tsx";

const LIBRARY_BODY_ID = "library-body";

export function LibraryColumn({
  panels,
  hidden,
  drawerOpen,
  tip,
  children,
}: {
  readonly panels: IPanelLayout;
  readonly hidden: boolean;
  readonly drawerOpen: boolean | null;
  readonly tip?: ReactNode;
  readonly children: ReactNode;
}) {
  const { library: columnOpen } = usePanelLayout(panels);
  const open = drawerOpen ?? columnOpen;
  return (
    <aside
      id={LIBRARY_ID}
      className="library"
      data-open={open}
      hidden={hidden || drawerOpen === false}
      aria-label="Library"
      tabIndex={-1}
    >
      {drawerOpen === null && (
        <header className="library-bar">
          <button
            type="button"
            className="library-toggle"
            data-action="toggle-library"
            aria-expanded={open}
            aria-controls={LIBRARY_BODY_ID}
            title={open ? "Hide library" : "Show the library"}
            onClick={() => panels.setOpen("library", !open)}
          >
            <Icon name="sidebar" />
            <span className={open ? "visually-hidden" : undefined}>
              {open ? "Hide the library" : "Library"}
            </span>
          </button>
        </header>
      )}
      <div id={LIBRARY_BODY_ID} className="library-body" hidden={!open}>
        {children}
      </div>
      {tip}
    </aside>
  );
}
