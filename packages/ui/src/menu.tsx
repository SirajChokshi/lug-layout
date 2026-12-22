import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export interface MenuItem {
  readonly action: string;
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
  readonly onSelect: () => void;
}

function enabledItems(list: HTMLElement | null): ReadonlyArray<HTMLButtonElement> {
  return list === null
    ? []
    : [...list.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
}

function step(list: HTMLElement | null, by: number): void {
  const items = enabledItems(list);
  if (items.length === 0) return;
  const at = items.findIndex((item) => item === document.activeElement);
  const next = at < 0 ? (by > 0 ? 0 : items.length - 1) : (at + by + items.length) % items.length;
  items[next]?.focus();
}

function typeAhead(list: HTMLElement | null, letter: string): void {
  const items = enabledItems(list);
  const at = items.findIndex((item) => item === document.activeElement);
  const ordered = [...items.slice(at + 1), ...items.slice(0, at + 1)];
  ordered.find((item) => item.textContent?.trim().toLowerCase().startsWith(letter))?.focus();
}

export function Menu({
  label,
  items,
}: {
  readonly label: string;
  readonly items: ReadonlyArray<MenuItem>;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return undefined;
    step(list.current, 1);
    const closeOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && root.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [open]);

  const close = (): void => {
    setOpen(false);
    button.current?.focus();
  };

  const onListKey = (event: KeyboardEvent<HTMLUListElement>): void => {
    switch (event.key) {
      case "ArrowDown":
        step(list.current, 1);
        break;
      case "ArrowUp":
        step(list.current, -1);
        break;
      case "Home":
        enabledItems(list.current)[0]?.focus();
        break;
      case "End":
        enabledItems(list.current).at(-1)?.focus();
        break;
      case "Escape":
        close();
        break;
      case "Tab":
        setOpen(false);
        return;
      default:
        if (
          event.key.length === 1 &&
          /\S/u.test(event.key) &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          typeAhead(list.current, event.key.toLowerCase());
          break;
        }
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={root} className="menu" data-open={open}>
      <button
        ref={button}
        type="button"
        className="menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {label}
      </button>
      {open && (
        <ul
          ref={list}
          id={listId}
          className="menu-list"
          role="menu"
          aria-label={label}
          onKeyDown={onListKey}
        >
          {items.map((item) => (
            <li
              key={item.action}
              role="none"
              data-separated={item.separatorBefore === true || undefined}
            >
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-action={item.action}
                disabled={item.disabled}
                tabIndex={-1}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                <span className="menu-item-label">{item.label}</span>
                {item.shortcut !== undefined && (
                  <kbd className="menu-item-keys">{item.shortcut}</kbd>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
