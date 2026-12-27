import { decode, decodedOrThrow } from "@brr/schema/decode";
import {
  STARTER_SHELF_FILE,
  StarterShelfV1,
  starterFilePath,
  starterPicturePath,
  type StarterV1,
} from "@brr/schema/starters";
import {
  MANIFEST_FILE,
  decodeWorldManifest,
  parseJsonText,
  rollingStockCount,
} from "@brr/schema/world";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import type { IEditor } from "../edit/editor.ts";
import { errorText } from "../edit/error-text.ts";
import type { FileActionOutcome, IWorldSession } from "../edit/world-session.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { EDITOR, EDITOR_CAMERA, PLAN_SERVICE, STARTER_FILES, WORLD_SESSION } from "../tokens.ts";
import type { IStarterFiles } from "./starter-files.ts";

export interface StarterWorldView {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly placements: number;
  readonly track: number;
  readonly picture: string | null;
}

export type StarterShelfStatus = "unread" | "reading" | "ready" | "failed";

interface UnsavedBlock {
  readonly starter: string;
  readonly world: string;
}

export interface WelcomeView {
  readonly open: boolean;
  readonly shelf: StarterShelfStatus;
  readonly starters: ReadonlyArray<StarterWorldView>;
  readonly opening: string | null;
  readonly startingEmpty: boolean;
  readonly error: string | null;
  readonly blockedByUnsaved: UnsavedBlock | null;
  readonly tableEmpty: boolean;
}

export interface IStarterWorlds {
  view(): WelcomeView;
  subscribe(listener: () => void): () => void;
  show(): void;
  dismiss(): void;
  prepare(): void;
  open(id: string): Promise<boolean>;
  startEmpty(): Promise<boolean>;
  discardUnsavedAndOpen(): Promise<boolean>;
}

type Offer = "none" | "emptyWorld" | "asked";

const UNREAD: WelcomeView = {
  open: false,
  shelf: "unread",
  starters: [],
  opening: null,
  startingEmpty: false,
  error: null,
  blockedByUnsaved: null,
  tableEmpty: true,
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

function sameView(a: WelcomeView, b: WelcomeView): boolean {
  return (
    a.open === b.open &&
    a.shelf === b.shelf &&
    a.starters === b.starters &&
    a.opening === b.opening &&
    a.startingEmpty === b.startingEmpty &&
    a.error === b.error &&
    a.blockedByUnsaved === b.blockedByUnsaved &&
    a.tableEmpty === b.tableEmpty
  );
}

@injectable()
export class StarterWorlds implements IStarterWorlds {
  private readonly listeners = new Set<() => void>();
  private state = UNREAD;
  private offer: Offer = "none";
  private ready = false;
  private seenWorld = false;
  private worldId: string | null = null;
  private download: Promise<unknown> | null = null;

  constructor(
    @inject(EDITOR)
    private readonly editor: Pick<IEditor, "snapshot" | "subscribe" | "warmModelImports">,
    @inject(WORLD_SESSION)
    private readonly session: Pick<
      IWorldSession,
      "importWorldFiles" | "discardUnsavedEdits" | "newWorld"
    >,
    @inject(STARTER_FILES) private readonly files: IStarterFiles,
    @inject(PLAN_SERVICE) private readonly plans: Pick<IPlanService, "plans">,
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "fitAllAtOnce">,
  ) {
    editor.subscribe(() => this.editorChanged());
    this.editorChanged();
  }

  view(): WelcomeView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  show(): void {
    this.offer = "asked";
    this.publish({
      error: null,
      blockedByUnsaved: null,
      shelf: this.state.shelf === "failed" ? "unread" : this.state.shelf,
    });
  }

  dismiss(): void {
    this.offer = "none";
    this.publish({ ...this.cancelDownload(), error: null, blockedByUnsaved: null });
  }

  prepare(): void {
    this.editor.warmModelImports("packed");
  }

  async open(id: string): Promise<boolean> {
    const starter = this.state.starters.find((s) => s.id === id);
    if (this.state.opening !== null || starter === undefined) return false;
    this.publish({ opening: id, error: null, blockedByUnsaved: null });
    this.prepare();
    let outcome: FileActionOutcome = "failed";
    let error: string | null = null;
    try {
      const files = this.filesOf(id);
      if (!(await this.stillWanted(files))) return false;
      outcome = await this.session.importWorldFiles(await files, starter.name);
      if (outcome !== "done") {
        error = this.editor.snapshot().fileError ?? "the starter can't be opened";
      }
    } catch (caught) {
      error = errorText(caught);
    }
    if (outcome === "done") {
      this.offer = "none";
      this.camera.fitAllAtOnce();
    }
    const world = this.editor.snapshot().world?.name ?? "";
    const blockedByUnsaved = outcome === "refusedUnsaved" ? { starter: id, world } : null;
    this.publish({ opening: null, error, blockedByUnsaved });
    return outcome === "done";
  }

  async startEmpty(): Promise<boolean> {
    if (this.tableEmpty()) {
      this.dismiss();
      return true;
    }
    if (this.state.startingEmpty) return false;
    this.publish({
      ...this.cancelDownload(),
      startingEmpty: true,
      error: null,
      blockedByUnsaved: null,
    });
    const made = await this.session
      .newWorld("")
      .finally(() => this.publish({ startingEmpty: false }));
    if (!made) {
      this.publish({ error: this.editor.snapshot().fileError ?? "a new world can't be made" });
    }
    return made;
  }

  async discardUnsavedAndOpen(): Promise<boolean> {
    const blocked = this.state.blockedByUnsaved;
    if (blocked === null || this.state.opening !== null) return false;
    const discarded = await this.session.discardUnsavedEdits();
    if (this.state.blockedByUnsaved !== blocked) return false;
    if (!discarded) {
      this.publish({
        error: this.editor.snapshot().fileError ?? "the unsaved edits can't be discarded",
      });
      return false;
    }
    return this.open(blocked.starter);
  }

  private cancelDownload(): Pick<WelcomeView, "opening"> {
    const opening = this.download === null ? this.state.opening : null;
    this.download = null;
    return { opening };
  }

  private async stillWanted(download: Promise<unknown>): Promise<boolean> {
    this.download = download;
    await Promise.allSettled([download]);
    if (this.download !== download) return false;
    this.download = null;
    return true;
  }

  private editorChanged(): void {
    const { status, world, readOnly } = this.editor.snapshot();
    this.ready = status === "ready" && world !== null;
    const changed = this.ready && world !== null && (!this.seenWorld || world.id !== this.worldId);
    if (this.ready && world !== null) {
      const empty = this.tableEmpty();
      if (this.state.opening !== null && !empty && (!this.seenWorld || world.id !== this.worldId)) {
        this.camera.fitAllAtOnce();
      }
      const opening = this.state.opening !== null;
      if (!this.seenWorld) {
        this.seenWorld = true;
        this.worldId = world.id;
        if (!opening) this.offer = empty && !readOnly ? "emptyWorld" : "none";
      } else if (world.id !== this.worldId) {
        this.worldId = world.id;
        if (!opening) this.offer = "none";
      } else if (!opening && this.offer === "emptyWorld" && (!empty || readOnly)) {
        this.offer = "none";
      }
    }
    if (changed) {
      if (this.download !== null) this.offer = "none";
      this.publish({
        ...this.cancelDownload(),
        error: null,
        blockedByUnsaved: null,
        shelf: this.state.shelf === "failed" ? "unread" : this.state.shelf,
      });
    } else if (this.offered() !== this.state.open) this.publish({});
  }

  private tableEmpty(): boolean {
    const { placements, track, unloaded } = this.editor.snapshot();
    return (
      placements === 0 &&
      unloaded.length === 0 &&
      (track?.pieces ?? 0) === 0 &&
      this.plans.plans().length === 0
    );
  }

  private offered(): boolean {
    return this.ready && this.offer !== "none";
  }

  private publish(patch: Partial<WelcomeView>): void {
    const next = {
      ...this.state,
      ...patch,
      open: this.offered(),
      tableEmpty: this.tableEmpty(),
    };
    if (sameView(next, this.state)) return;
    this.state = next;
    for (const listener of this.listeners) listener();
    if (next.open && next.shelf === "unread") void this.readShelf();
  }

  private async readShelf(): Promise<void> {
    this.publish({ shelf: "reading" });
    try {
      const shelf = decodedOrThrow(
        decode(StarterShelfV1, await this.json(STARTER_SHELF_FILE), STARTER_SHELF_FILE),
        "the starter list can't be read",
      );
      const starters = await Promise.all(
        shelf.starters.map((starter) => this.starterView(starter)),
      );
      this.publish({ shelf: "ready", starters });
    } catch (error) {
      this.publish({ shelf: "failed", error: errorText(error) });
    }
  }

  private async starterView(starter: StarterV1): Promise<StarterWorldView> {
    const path = starterFilePath(starter.world, MANIFEST_FILE);
    const manifest = decodedOrThrow(
      decodeWorldManifest(await this.json(path), path),
      `the starter ${starter.world} can't be read`,
    );
    return {
      id: starter.world,
      name: manifest.name,
      summary: starter.summary,
      placements: manifest.placements + rollingStockCount(manifest.consists),
      track: manifest.track,
      picture: this.files.url(starterPicturePath(starter.world)),
    };
  }

  private async json(path: string): Promise<unknown> {
    const text = utf8.decode(await this.files.read(path));
    return decodedOrThrow(parseJsonText(text, path), `${path} can't be read`);
  }

  private async filesOf(id: string): Promise<ReadonlyMap<string, Uint8Array>> {
    const directory = starterFilePath(id, "");
    const paths = this.files.paths().filter((path) => path.startsWith(directory));
    const read = await Promise.all(
      paths.map(
        async (path) => [path.slice(directory.length), await this.files.read(path)] as const,
      ),
    );
    return new Map(read);
  }
}
