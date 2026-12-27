import {
  commandBlocker,
  commandActive,
  commandEnabled,
  commandSpec,
  type CommandId,
  type EditorSnapshot,
  type HistoryView,
  type IEditor,
  type IInputController,
  type PlaySnapshot,
  type RunnableCommandId,
} from "@brr/client";
import { useSyncExternalStore } from "react";
import { shortcutText } from "./keys.tsx";
import { Menu } from "./menu.tsx";

const FILE_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ["new-world", "open-world", "world-versions", "prepare-offline", "show-starters"],
  [
    "import-model",
    "import-layout",
    "open-club-folder",
    "import-bluebrick",
    "add-to-world",
    "import-world",
    "open-plan",
  ],
  ["export-world", "export-ldraw", "save-plan", "print-sheets", "save-picture", "save-picture-2x"],
];

function offered(id: RunnableCommandId, snapshot: EditorSnapshot): boolean {
  return id !== "save-plan" || snapshot.activePlan !== null;
}

const EDIT_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ["undo", "redo"],
  ["copy", "paste", "duplicate", "delete"],
  ["show-layout-objects", "select-all", "group", "ungroup"],
  ["clear-rulers"],
];

const VIEW_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [["toggle-joins"]];

const HELP_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ["open-palette", "show-shortcuts", "show-accessibility"],
];

function historyStep(step: string, done: string | null): string {
  return done === null ? step : `${step} ${done}`;
}

export function commandLabel(id: CommandId, history: HistoryView): string {
  const title = commandSpec(id).title;
  switch (id) {
    case "undo":
      return historyStep(title, history.undoTitle ?? history.undoLabel);
    case "redo":
      return historyStep(title, history.redoTitle ?? history.redoLabel);
    default:
      return title;
  }
}

export function historyCommandEnabled(
  id: CommandId,
  snapshot: EditorSnapshot,
  play: PlaySnapshot,
  editor: Pick<IEditor, "queuedEditsWaiting">,
): boolean {
  if (commandEnabled(id, snapshot, play)) return true;
  return (
    (id === "undo" || id === "redo") &&
    editor.queuedEditsWaiting?.() === true &&
    commandBlocker(id, snapshot, play)?.status === "no-change"
  );
}

export function useQueuedEdits(
  editor: Pick<IEditor, "queuedEditsWaiting" | "onQueuedEdits">,
): boolean {
  return useSyncExternalStore(
    (listener) => editor.onQueuedEdits?.(listener) ?? (() => undefined),
    () => editor.queuedEditsWaiting?.() === true,
  );
}

function CommandMenu({
  label,
  groups,
  editor,
  play,
  input,
}: {
  readonly label: string;
  readonly groups: ReadonlyArray<ReadonlyArray<RunnableCommandId>>;
  readonly editor: Pick<IEditor, "snapshot" | "onQueuedEdits" | "queuedEditsWaiting">;
  readonly play: PlaySnapshot;
  readonly input: IInputController;
}) {
  useQueuedEdits(editor);
  return (
    <Menu
      label={label}
      items={() => {
        const snapshot = editor.snapshot();
        return groups.flatMap((ids, group) =>
          ids
            .filter((id) => offered(id, snapshot))
            .map((id, index) => ({
              action: id,
              label: commandLabel(id, snapshot.history),
              shortcut: shortcutText(id),
              separatorBefore: group > 0 && index === 0,
              disabled: !historyCommandEnabled(id, snapshot, play, editor),
              ...(id === "toggle-joins" ? { toggle: commandActive(id, snapshot) } : {}),
              onSelect: () => input.run(id, performance.now()),
            })),
        );
      }}
    />
  );
}

const NARROW_FILE_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ...FILE_MENU,
  ["show-accessibility"],
];

interface MenuProps {
  readonly editor: Pick<IEditor, "snapshot" | "onQueuedEdits" | "queuedEditsWaiting">;
  readonly play: PlaySnapshot;
  readonly input: IInputController;
}

export function FileMenu({ narrow = false, ...props }: MenuProps & { readonly narrow?: boolean }) {
  return <CommandMenu label="File" groups={narrow ? NARROW_FILE_MENU : FILE_MENU} {...props} />;
}

export function EditMenu(props: MenuProps) {
  return <CommandMenu label="Edit" groups={EDIT_MENU} {...props} />;
}

export function ViewMenu(props: MenuProps) {
  return <CommandMenu label="View" groups={VIEW_MENU} {...props} />;
}

export function HelpMenu(props: MenuProps) {
  return <CommandMenu label="Help" groups={HELP_MENU} {...props} />;
}
