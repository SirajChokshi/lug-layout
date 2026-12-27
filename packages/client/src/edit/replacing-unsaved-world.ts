import type { IConfirmations } from "../outcomes/confirmations.ts";
import type { IEditor } from "./editor.ts";

export function replacingUnsavedWorld(
  editor: Pick<IEditor, "snapshot">,
  confirmations: IConfirmations,
  replacement: string,
  replace: () => unknown,
  cancel: () => void = () => undefined,
): void {
  const { storageError, unsavedEdits, world } = editor.snapshot();
  if (storageError === null || !unsavedEdits) {
    replace();
    return;
  }
  void confirmations
    .ask({
      title: `Replace unsaved "${world?.name ?? ""}"?`,
      detail: `Its unsaved edits will be lost when ${replacement} opens.`,
      action: "Replace",
    })
    .then((confirmed) => {
      if (confirmed) return replace();
      cancel();
      return undefined;
    });
}

export function retryingWorldImport(
  editor: Pick<IEditor, "snapshot" | "retryWorldImport">,
  confirmations: IConfirmations,
): void {
  const file = editor.snapshot().worldRetry?.file ?? "";
  replacingUnsavedWorld(editor, confirmations, file, () => editor.retryWorldImport());
}
