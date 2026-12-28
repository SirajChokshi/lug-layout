import type { EditorSnapshot, IEditor } from "@brr/client";
import type { KitIndexEntry, KitLibrary as KitLibraryName } from "@brr/schema/world";
import { memo, useRef, type ChangeEvent } from "react";
import { useConfirmations } from "./confirm-dialog.tsx";
import { downloadBlob } from "./download.ts";
import { chosenFiles } from "./model-files.ts";

const KIT_FIELDS = [
  "kits",
  "openingFile",
  "readOnly",
  "status",
  "storageError",
] as const satisfies ReadonlyArray<keyof EditorSnapshot>;

type KitSnapshot = Pick<EditorSnapshot, (typeof KIT_FIELDS)[number]>;

interface KitLibraryProps {
  readonly editor: IEditor;
  readonly snapshot: KitSnapshot;
}

const SHELVES: ReadonlyArray<readonly [KitLibraryName, string]> = [
  ["personal", "Personal"],
  ["club", "Club"],
];

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function countText(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function modelContents({ placements, parts }: KitIndexEntry): ReadonlyArray<string> {
  if (placements === 0) return [];
  return [
    parts === undefined
      ? countText(placements, "model", "models")
      : countText(parts, "part", "parts"),
  ];
}

function kitContents(kit: KitIndexEntry): string {
  const { track } = kit;
  const parts = modelContents(kit);
  const pieces = track > 0 ? [countText(track, "track piece", "track pieces")] : [];
  return [...parts, ...pieces].join(", ");
}

function sameKitInputs(before: KitLibraryProps, after: KitLibraryProps): boolean {
  return (
    before.editor === after.editor &&
    KIT_FIELDS.every((field) => before.snapshot[field] === after.snapshot[field])
  );
}

export const KitLibrary = memo(function KitLibrary({ editor, snapshot }: KitLibraryProps) {
  const confirmations = useConfirmations();
  const input = useRef<HTMLInputElement>(null);
  const { kits, openingFile, readOnly } = snapshot;
  const stored = snapshot.status === "ready" && snapshot.storageError === null;
  const onAdd = (event: ChangeEvent<HTMLInputElement>): void => {
    const field = event.currentTarget;
    const files = chosenFiles(field.files ?? []);
    field.value = "";
    if (files.length > 0) void editor.addKitFiles(files);
  };
  const onDownload = (kit: KitIndexEntry): void => {
    void editor.exportKit(kit.id).then((file) => {
      if (file) {
        downloadBlob(file.fileName, new Blob([file.bytes.slice()], { type: "application/zip" }));
      }
    });
  };
  const onRemove = (kit: KitIndexEntry): void => {
    void confirmations
      .ask({
        title: `Remove the kit "${kit.name}"?`,
        detail: "This can't be undone.",
        action: "Remove",
      })
      .then((confirmed) => {
        if (confirmed) void editor.removeKit(kit.id);
      });
  };
  return (
    <details className="kit-library" aria-label="Kits">
      <summary>
        <span>Kits</span>
        <span className="palette-count">{countText(kits.length, "kit", "kits")}</span>
      </summary>
      {SHELVES.map(([library, title]) => {
        const shelved = kits.filter((kit) => kit.library === library);
        if (shelved.length === 0) return null;
        return (
          <div key={library} className="kit-shelf" data-library={library}>
            <h3>{title}</h3>
            <ul>
              {shelved.map((kit) => (
                <li key={kit.id} className="kit-row">
                  <button
                    type="button"
                    className="palette-kit"
                    data-kit={kit.id}
                    disabled={readOnly || openingFile !== null}
                    onClick={() => void editor.placeKit(kit.id)}
                  >
                    <span className="palette-kit-name">{kit.name}</span>
                    <span className="palette-kit-meta">{kitContents(kit)}</span>
                  </button>
                  <button
                    type="button"
                    data-action="open-kit"
                    aria-label={`Open ${kit.name} as a world`}
                    title="Open as a world"
                    disabled={snapshot.status === "stopped"}
                    onClick={() => void editor.openKit(kit.id)}
                  >
                    Open
                  </button>
                  <button type="button" title="Download" onClick={() => onDownload(kit)}>
                    File
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${kit.name}`}
                    title="Remove"
                    onClick={() => onRemove(kit)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <button
        type="button"
        className="kit-add"
        data-action="add-kit-file"
        disabled={!stored}
        onClick={() => input.current?.click()}
      >
        Add club kit files
      </button>
      <input
        ref={input}
        className="world-import"
        type="file"
        accept=".zip,application/zip"
        multiple
        aria-label="Add club kit files (.brr.zip)"
        onChange={onAdd}
      />
    </details>
  );
}, sameKitInputs);
