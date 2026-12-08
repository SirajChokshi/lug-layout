import type { MouseEvent } from "react";

export const LAYOUT_ID = "layout";
export const LIBRARY_ID = "library";
export const SIDE_PANEL_ID = "side-panel";

function jumpTo(event: MouseEvent<HTMLAnchorElement>, target: string): void {
  const element = document.getElementById(target);
  if (!element) return;
  event.preventDefault();
  element.focus();
}

function SkipLink({ target, label }: { readonly target: string; readonly label: string }) {
  return (
    <a href={`#${target}`} onClick={(event) => jumpTo(event, target)}>
      {label}
    </a>
  );
}

export function SkipLinks({
  libraryShown,
  sidePanelShown,
}: {
  readonly libraryShown: boolean;
  readonly sidePanelShown: boolean;
}) {
  return (
    <nav className="skip-links" aria-label="Skip links">
      <SkipLink target={LAYOUT_ID} label="Skip to the layout" />
      {libraryShown && <SkipLink target={LIBRARY_ID} label="Skip to the library" />}
      {sidePanelShown && <SkipLink target={SIDE_PANEL_ID} label="Skip to the side panel" />}
    </nav>
  );
}
