import { Icon } from "./icons/icon.tsx";
import { LIBRARY_ID, SIDE_PANEL_ID } from "./skip-links.tsx";
import { useTouchPress } from "./use-touch-press.ts";

export type Drawer = "library" | "side";

function DrawerToggle({
  drawer,
  label,
  open,
  onToggle,
}: {
  readonly drawer: Drawer;
  readonly label: string;
  readonly open: Drawer | null;
  readonly onToggle: (drawer: Drawer) => void;
}) {
  const library = drawer === "library";
  const touchPress = useTouchPress();
  return (
    <button
      type="button"
      className={library ? "tool-button" : "tool-button drawer-toggle-side"}
      data-action={library ? "toggle-library" : "toggle-side-drawer"}
      aria-expanded={open === drawer}
      aria-controls={library ? LIBRARY_ID : SIDE_PANEL_ID}
      {...touchPress}
      onClick={() => onToggle(drawer)}
    >
      <Icon name="sidebar" />
      <span className="visually-hidden">{label}</span>
      <span className="tool-tip" aria-hidden="true">
        {label}
      </span>
    </button>
  );
}

export function DrawerToggles({
  open,
  libraryShown,
  onToggle,
}: {
  readonly open: Drawer | null;
  readonly libraryShown: boolean;
  readonly onToggle: (drawer: Drawer) => void;
}) {
  return (
    <div className="drawer-toggles">
      {libraryShown && (
        <DrawerToggle drawer="library" label="Library" open={open} onToggle={onToggle} />
      )}
      <DrawerToggle drawer="side" label="Side panel" open={open} onToggle={onToggle} />
    </div>
  );
}
