import type { IEditor } from "@brr/client";
import { useMemo, useRef, type ChangeEvent, type ReactNode } from "react";
import {
  BLUEBRICK_FILE_ACCEPT,
  importModelFiles,
  LAYOUT_FILE_ACCEPT,
  MODEL_FILE_ACCEPT,
} from "./model-files.ts";

export interface ModelFilePicker {
  pickModels(): void;
  pickLayout(): void;
  pickBlueBrick(): void;
}

export function useModelFilePicker(editor: IEditor): {
  readonly picker: ModelFilePicker;
  readonly inputs: ReactNode;
} {
  const modelInput = useRef<HTMLInputElement>(null);
  const layoutInput = useRef<HTMLInputElement>(null);
  const blueBrickInput = useRef<HTMLInputElement>(null);
  const picker = useMemo<ModelFilePicker>(
    () => ({
      pickModels: () => modelInput.current?.click(),
      pickLayout: () => layoutInput.current?.click(),
      pickBlueBrick: () => blueBrickInput.current?.click(),
    }),
    [],
  );

  const onImportModel = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const files = [...(input.files ?? [])];
    input.value = "";
    void importModelFiles(editor, files);
  };

  const onImportLayout = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    void file
      .arrayBuffer()
      .then((buffer) => editor.importLayoutFile({ name: file.name, bytes: new Uint8Array(buffer) }))
      .finally(() => {
        input.value = "";
      });
  };

  const onImportBlueBrick = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    void file
      .arrayBuffer()
      .then((buffer) =>
        editor.importBlueBrickFile({ name: file.name, bytes: new Uint8Array(buffer) }),
      )
      .finally(() => {
        input.value = "";
      });
  };

  const inputs = (
    <>
      <input
        ref={modelInput}
        className="world-import model-file-import"
        type="file"
        accept={MODEL_FILE_ACCEPT}
        multiple
        aria-label="Import a model file (.io, .ldr, .mpd)"
        onChange={onImportModel}
      />
      <input
        ref={layoutInput}
        className="world-import layout-file-import"
        type="file"
        accept={LAYOUT_FILE_ACCEPT}
        aria-label="Import an LDraw file's submodels as a layout (.ldr, .mpd)"
        onChange={onImportLayout}
      />
      <input
        ref={blueBrickInput}
        className="world-import bluebrick-file-import"
        type="file"
        accept={BLUEBRICK_FILE_ACCEPT}
        aria-label="Import a BlueBrick map (.bbm)"
        onChange={onImportBlueBrick}
      />
    </>
  );
  return { picker, inputs };
}
