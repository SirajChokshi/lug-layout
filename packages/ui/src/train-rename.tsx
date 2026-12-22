import { useState, type FormEvent, type KeyboardEvent } from "react";

const TRAIN_NAME_MAX_LENGTH = 40;

interface TrainRenameProps {
  readonly name: string;
  readonly named: boolean;
  readonly disabled: boolean;
  readonly onRename: (name: string, eventTimeMs: number) => void;
}

export function TrainRename({ name, named, disabled, onRename }: TrainRenameProps) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <button
        type="button"
        className="train-rename"
        disabled={disabled}
        aria-label={`Rename ${name}`}
        title={`Rename ${name}`}
        onClick={() => setDraft(named ? name : "")}
      >
        Rename
      </button>
    );
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onRename(draft, event.timeStamp);
    setDraft(null);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") setDraft(null);
  };
  return (
    <form className="train-rename-form" onSubmit={submit}>
      <input
        type="text"
        aria-label={`New name for ${name}`}
        placeholder={name}
        maxLength={TRAIN_NAME_MAX_LENGTH}
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={keys}
        onKeyUp={keys}
      />
      <button type="submit">Save</button>
      <button type="button" onClick={() => setDraft(null)}>
        Cancel
      </button>
    </form>
  );
}
