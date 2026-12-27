import {
  CLUB_LIBRARY,
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  OUTCOMES,
  STARTER_WORLDS,
} from "@brr/client";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, Fragment, type ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { ConfirmationsContext, ConfirmHost } from "./confirm-dialog.tsx";
import { useFileCommands } from "./file-menu.tsx";
import { useModelFilePicker } from "./model-file-picker.tsx";

afterEach(cleanup);

const GONE = "A requested file or directory could not be found";

function clientContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container;
}

function FileInputs({ container }: { readonly container: Container }): ReactNode {
  const editor = container.get(EDITOR);
  const snapshot = editor.snapshot();
  const { picker, inputs } = useModelFilePicker(editor, container.get(CLUB_LIBRARY));
  const { elements } = useFileCommands(editor, snapshot, container.get(STARTER_WORLDS), picker);
  return createElement(Fragment, null, inputs, elements, createElement(ConfirmHost));
}

function pickGoneFile(label: string, name: string): void {
  const file = new File(["moved after it was picked"], name);
  file.arrayBuffer = () => Promise.reject(new DOMException(`${GONE}.`, "NotFoundError"));
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
}

it.each([
  ["Import a .brr.zip world", "hall.brr.zip"],
  ["Import a .brr.zip world", "club-yard.bbm"],
  ["Add a world or plan file to this world (.brr.zip, .brrplan.zip)", "corner.brrplan.zip"],
  ["Import an LDraw file's submodels as a layout (.ldr, .mpd)", "yard.mpd"],
  ["Import a BlueBrick map (.bbm)", "club-yard.bbm"],
  ["Open a .brrplan.zip plan file", "show.brrplan.zip"],
])("%s: names %s and says why when the browser can't read it any more", async (label, name) => {
  const container = clientContainer();
  const outcomes = container.get(OUTCOMES);
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(FileInputs, { container }),
    ),
  );

  pickGoneFile(label, name);

  await waitFor(() =>
    expect(outcomes.latest()?.text).toMatchObject({
      headline: `Import ${name}`,
      detail: `the file couldn't be read: ${GONE}`,
    }),
  );
});
