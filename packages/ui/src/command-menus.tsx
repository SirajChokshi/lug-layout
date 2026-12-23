import {
  commandEnabled,
  commandSpec,
  type IEditor,
  type IInputController,
  type PlaySnapshot,
  type RunnableCommandId,
} from "@brr/client";
import { shortcutText } from "./keys.tsx";
import { Menu } from "./menu.tsx";

const FILE_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ["new-world", "open-world", "show-starters"],
  [
    "import-model",
    "import-layout",
    "open-club-folder",
    "import-bluebrick",
    "add-to-world",
    "import-world",
  ],
  ["export-world", "print-sheets", "save-picture", "save-picture-2x"],
];

const EDIT_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ["undo", "redo"],
  ["copy", "paste", "duplicate", "delete"],
  ["select-all", "group", "ungroup"],
  ["clear-rulers"],
];

const HELP_MENU: ReadonlyArray<ReadonlyArray<RunnableCommandId>> = [
  ["open-palette", "show-shortcuts"],
];

function CommandMenu({
  label,
  groups,
  editor,
  play,
  input,
}: {
  readonly label: string;
  readonly groups: ReadonlyArray<ReadonlyArray<RunnableCommandId>>;
  readonly editor: Pick<IEditor, "snapshot">;
  readonly play: PlaySnapshot;
  readonly input: IInputController;
}) {
  return (
    <Menu
      label={label}
      items={() =>
        groups.flatMap((ids, group) =>
          ids.map((id, index) => ({
            action: id,
            label: commandSpec(id).title,
            shortcut: shortcutText(id),
            separatorBefore: group > 0 && index === 0,
            disabled: !commandEnabled(id, editor.snapshot(), play),
            onSelect: () => input.run(id, performance.now()),
          })),
        )
      }
    />
  );
}

interface MenuProps {
  readonly editor: Pick<IEditor, "snapshot">;
  readonly play: PlaySnapshot;
  readonly input: IInputController;
}

export function FileMenu(props: MenuProps) {
  return <CommandMenu label="File" groups={FILE_MENU} {...props} />;
}

export function EditMenu(props: MenuProps) {
  return <CommandMenu label="Edit" groups={EDIT_MENU} {...props} />;
}

export function HelpMenu(props: MenuProps) {
  return <CommandMenu label="Help" groups={HELP_MENU} {...props} />;
}
