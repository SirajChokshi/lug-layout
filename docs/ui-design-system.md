# UI design system

The editor's screen follows the layout that Figma, Blender, Fusion 360 and Apple's pro apps share: a menubar with the document's menus, name and save state; a toolbar of tools, actions and view controls; the library on the left; one inspector on the right whose content follows the task; and the current tool's hints in the status bar. This page is the small set of tokens and patterns every surface uses. The critique that led to it, with screenshots of every surface it replaced, is in the Project store (`docs/ui-cleanup-critique.md`).

## Rules

1. **One canonical home per command.** Every command is a menu item, and Find (Ctrl+K) lists every menu item (`COMMANDS` in `packages/client/src/commands/editor-commands.ts`). A toolbar button or a shortcut may mirror a command once. Panels don't hold command buttons that a menu already has.
2. **Feedback about the current gesture appears once,** next to the pointer (the placement chip), not again in the toolbar, the inspector and the status bar.
3. **Nothing renders that can't act now.** No zero counts, no rows for things that don't exist yet, no "not set". A section with nothing to say doesn't render.
4. **One prominent button per section** (`.button-primary`); every other button is the flat default from `base.css`.
5. **No new section dialect.** The right column's sections are `InspectorSection`s with property rows.
6. **Open only what the task needs.** Forms used once a session (a new table type, the event details, saving a kit) open on demand.
7. **No new hot-path allocations.** Panels read the snapshot they already read; nothing subscribes per frame.

## Tokens

All in `packages/ui/src/tokens.css`; components never use literals.

| Kind | Tokens | Use |
|---|---|---|
| Spacing | `--space-1` 2, `--space-2` 4, `--space-4` 8, `--space-6` 12, `--space-7` 16, `--space-8` 24 | A 4 px grid. `--space-3` (6) and `--space-5` (10) stay for older rules only. Section bodies pad 12 at the sides, rows sit 8 apart. |
| Type | `--text-caption` 10, `--text-small` 11, `--text-body` 12, `--text-heading` 13, `--text-display` 15 | Keys and badges; glances, hints and labels; body; section titles and the inspector's subject; dialog titles. Sentence case, no uppercase eyebrows in new work. |
| Surface | `--surface-canvas`, `--surface-chrome`, `--surface-panel-solid`, `--surface-sunken`, `--elevation-2` (menus, popovers), `--elevation-3` (dialogs) | Bars use chrome; columns, menus and dialogs use panel; fields and wells use sunken. |
| Text | `--text-primary`, `--text-secondary`, `--text-muted` (4.5:1 on panel), `--text-disabled` | |
| Accent and status | `--accent`, `--accent-hover`, `--accent-soft`, `--status-ok`, `--status-warn`, `--status-danger` and their `-soft` fills | One accent. Status colours never stand alone: a word or a shape says the same. |
| Shape | `--radius-sm` for controls, `--radius-lg` for menus and dialogs | Borders only on fields, popovers and the primary button. |
| Targets | `--control-height` 22 (28 on a coarse pointer), `--control-min-size` (24 on a coarse pointer) | `base.css` applies the minimum to every control. |

## One icon set

The hinted multi-tone glyphs in `packages/ui/src/icons/glyphs.ts`, drawn on a 16 px grid and fitted to whole pixels at 16, 20 and 24 px (`hinting.test.ts`). Use 16 px in the toolbar and inspector and 20 px for the brand. Don't use text characters (`−`, `+`, `×`, `↑`, `↓`, `▸`) as icons: draw a glyph (`chevron` is the disclosure mark).

## Patterns

### Menubar menu

`Menu` (`packages/ui/src/menu.tsx`): a menubar button that opens a raised list of items, each with an optional shortcut and an optional separator above it. Arrow keys, Home and End move, a letter jumps to the next item starting with it, Enter or a click runs an item and returns focus to the button, Esc closes, Tab leaves. The File menu (`file-menu.tsx`) is the first; its commands are the `File` group in `COMMANDS`, run by `useFileCommands`, which also owns the hidden file inputs and the Worlds dialog.

### Document title

`WorldTitle` (`world-title.tsx`): the world's name, its save state ("Saved", "Saving…", "Not saved" with Retry), and flags only when they apply (not backed up, read-only, storage unavailable, a picture being saved). Hovering the save state gives the world's contents.

### Toolbar

Three groups in a fixed order, divided by a 1 px rule: tools (modal, shown pressed while active), actions (one-shot), and view (camera). Buttons are 24 px icons with a tooltip that names the command and its shortcut. Only the Build, Plan and Play tabs carry labels.

### Inspector

One column on the right (`side-panel.tsx`). Its sections, in order: the active tool's options, the selection, the world (only when there's something to report), then layers and the minimap. Each is an `InspectorSection` (`inspector-section.tsx`): a 28 px header with the chevron, a sentence-case title and a muted glance at the right, over a body padded 12 at the sides. Inside, label and value pairs use property rows.

### Dialogs

`.overlay` plus a panel with `role="dialog"`, `aria-modal` and `keepTabInside` (Tab stays inside), a header with the title and a Close button showing Esc, and at most one `.button-primary`. While one is open, editor keys are held (`overlayOpen` in `useEditorKeys`) and Esc closes it.

### Status bar

The trademark line, Credits and About at the right (the licensing rule requires the line in the footer).
