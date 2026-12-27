import { useState, type FormEvent, type KeyboardEvent } from "react";
import { focusedByPointer, focusLayout } from "./use-editor-input.ts";

const TRAIN_NAME_MAX_LENGTH = 40;

interface TrainRenameProps {
  readonly train: number;
  readonly name: string;
  readonly named: boolean;
  readonly disabled: boolean;
  readonly onRename: (name: string, eventTimeMs: number) => void;
}

interface RenameDraft {
  readonly train: number;
  readonly text: string;
}

export function TrainRename({ train, name, named, disabled, onRename }: TrainRenameProps) {
  const [draft, setDraft] = useState<RenameDraft | null>(null);
  const [returnFocus, setReturnFocus] = useState(false);
  const open = draft !== null && draft.train === train && !disabled ? draft : null;
  if (draft !== null && open === null) setDraft(null);
  if (open === null) {
    return (
      <button
        type="button"
        className="train-rename"
        disabled={disabled}
        aria-label={`Rename ${name}`}
        title={`Rename ${name}`}
        autoFocus={returnFocus}
        onClick={(event) => {
          setReturnFocus(!focusedByPointer(event.currentTarget));
          setDraft({ train, text: named ? name : "" });
        }}
      >
        Rename
      </button>
    );
  }
  const close = () => {
    setDraft(null);
    if (!returnFocus) focusLayout();
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onRename(open.text, event.timeStamp);
    close();
  };
  const keys = (event: KeyboardEvent<HTMLFormElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  return (
    <form className="train-rename-form" onSubmit={submit} onKeyDown={keys}>
      <input
        type="text"
        aria-label={`New name for ${name}`}
        placeholder={name}
        maxLength={TRAIN_NAME_MAX_LENGTH}
        value={open.text}
        autoFocus
        onChange={(event) => setDraft({ train, text: event.currentTarget.value })}
      />
      <button type="submit">Save</button>
      <button type="button" onClick={close}>
        Cancel
      </button>
    </form>
  );
}
