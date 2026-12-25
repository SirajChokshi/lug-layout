import { readZip, writeStoredZip, type ZipEntry } from "@brr/storage/zip";
import { chosen } from "../editor-choice.test-support.ts";
import {
  STUD,
  below,
  broughtIn,
  importedItem,
  modelFile,
  pick,
  settled,
  snapshotWhen,
  spot,
  type Ground,
  type StepNature,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type LibraryStep =
  | {
      readonly op: "import";
      readonly file: string;
      readonly version: number;
      readonly at: Ground;
      readonly turns: number;
    }
  | { readonly op: "update"; readonly file: string; readonly version: number }
  | { readonly op: "decline"; readonly file: string; readonly version: number }
  | {
      readonly op: "owned-parts";
      readonly model: number;
      readonly at: Ground;
      readonly turns: number;
    }
  | { readonly op: "swap"; readonly from: number; readonly to: number }
  | { readonly op: "take-out"; readonly copy: number; readonly piece: number }
  | {
      readonly op: "kit";
      readonly copies: ReadonlyArray<number>;
      readonly name: string;
      readonly at: Ground;
    }
  | { readonly op: "import-layout"; readonly at: Ground }
  | { readonly op: "add-world"; readonly at: Ground }
  | { readonly op: "new-world"; readonly name: string }
  | { readonly op: "import-world" }
  | { readonly op: "stray"; readonly placement: number }
  | { readonly op: "remove-unloaded"; readonly record: number };

const NATURES: Readonly<Record<LibraryStep["op"], StepNature>> = {
  import: { opensWorld: null, changesLibrary: true },
  update: { opensWorld: null, changesLibrary: true },
  decline: { opensWorld: null, changesLibrary: true },
  "owned-parts": { opensWorld: null, changesLibrary: false },
  swap: { opensWorld: null, changesLibrary: false },
  "take-out": { opensWorld: null, changesLibrary: false },
  kit: { opensWorld: null, changesLibrary: false },
  "import-layout": { opensWorld: null, changesLibrary: true },
  "add-world": { opensWorld: null, changesLibrary: false },
  "new-world": { opensWorld: "same", changesLibrary: false },
  "import-world": { opensWorld: "same", changesLibrary: true },
  stray: { opensWorld: "changed", changesLibrary: true },
  "remove-unloaded": { opensWorld: "changed", changesLibrary: false },
};

function isLibraryStep(step: WalkStep): step is LibraryStep {
  return Object.hasOwn(NATURES, step.op);
}

const LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";
const UNTURNED = "1 0 0 0 1 0 0 0 1";
const SHED = "walk-shed.ldr";
const PLATFORM = "walk-platform.mpd";
const LAYOUT = "walk-layout.ldr";
const SHEDS: ReadonlyArray<ReadonlyArray<string>> = [
  [`1 4 0 -24 0 ${UNTURNED} 3001.dat`],
  [`1 4 0 -24 0 ${UNTURNED} 3001.dat`, `1 14 0 -48 0 ${UNTURNED} 3001.dat`],
  [`1 15 0 -8 0 ${UNTURNED} 3020.dat`, `1 1 0 -32 0 ${UNTURNED} 3001.dat`],
];
const FIGURE_HATS: ReadonlyArray<ReadonlyArray<string>> = [
  [],
  [`1 4 0 -48 0 ${UNTURNED} 3005.dat`],
  [`1 2 0 -48 0 ${UNTURNED} 3062b.dat`],
];
const VERSIONS = 3;
const KIT_NAMES = ["Corner", "Siding", "Row"];
const WORLD_NAMES = ["Club night", "Sketch", ""];
const OWN_PREFIX = "import:";
const SHARDS_FOLDER = "shards/";
const STRAY_PART = "ldraw:3811m";
const MOST_COMBINED = 20;
const MOST_STRAYS = 2;
const FAR = 128 * STUD;

function text(lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode([...lines, ""].join("\n"));
}

function platformFile(version: number): Uint8Array {
  return text([
    `0 FILE ${PLATFORM}`,
    `0 ${PLATFORM}, a builder's own model`,
    `0 Name: ${PLATFORM}`,
    "0 Author: a builder",
    LICENSE,
    `1 7 0 0 0 ${UNTURNED} walk platform.ldr`,
    `1 4 -30 -24 10 ${UNTURNED} walk figure.ldr`,
    `1 1 30 -24 10 ${UNTURNED} walk figure.ldr`,
    "0 NOFILE",
    "0 FILE walk platform.ldr",
    "0 Walk platform",
    "0 Name: walk platform.ldr",
    `1 16 0 0 0 ${UNTURNED} 3958.dat`,
    "0 NOFILE",
    "0 FILE walk figure.ldr",
    "0 Walk figure",
    "0 Name: walk figure.ldr",
    `1 16 0 0 0 ${UNTURNED} 3005.dat`,
    `1 14 0 -24 0 ${UNTURNED} 3062b.dat`,
    ...(FIGURE_HATS[version] ?? []),
    "0 NOFILE",
  ]);
}

function layoutFile(): Uint8Array {
  return text([
    `0 FILE ${LAYOUT}`,
    "0 A builder's layout of three towers and a brick on one of them",
    "0 Author: a builder",
    `1 4 0 -48 0 ${UNTURNED} 3001.dat`,
    "1 16 100 0 20 0 0 1 0 1 0 -1 0 0 walk-tower.ldr",
    `1 16 -100 -4 0 ${UNTURNED} walk-tower.ldr`,
    `1 16 0 0 0 ${UNTURNED} walk-tower.ldr`,
    "0 FILE walk-tower.ldr",
    `1 1 0 0 0 ${UNTURNED} 3001.dat`,
    `1 2 0 -24 0 ${UNTURNED} 3001.dat`,
  ]);
}

function fileBytes(file: string, version: number): Uint8Array | null {
  if (file === PLATFORM) return platformFile(version);
  const shed = SHEDS[version];
  return file === SHED && shed ? modelFile(SHED, shed) : null;
}

function versionKey(file: string, version: number): string {
  return `${file}#${version}`;
}

async function imported(session: WalkSession, file: string, version: number) {
  const bytes = fileBytes(file, version);
  if (bytes === null) return null;
  const item = await importedItem(session, file, bytes);
  session.items.set(versionKey(file, version), item);
  return item;
}

function ownModels(session: WalkSession): ReadonlyArray<string> {
  return session.editor
    .snapshot()
    .catalog.flatMap((item) => (item.id.startsWith(OWN_PREFIX) ? [item.id] : []))
    .toSorted();
}

function copiesOf(session: WalkSession, items: Iterable<string>) {
  return session.editor
    .placedCopies(new Set(items))
    .toSorted((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : a.x - b.x || a.z - b.z));
}

function copies(session: WalkSession) {
  return copiesOf(session, session.items.values());
}

function platformCopies(session: WalkSession) {
  return copiesOf(
    session,
    [...session.items].flatMap(([key, item]) => (key.startsWith(`${PLATFORM}#`) ? [item] : [])),
  );
}

function unloadedRecords(session: WalkSession) {
  return session.editor
    .snapshot()
    .unloaded.toSorted((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

function historyIsEmpty(session: WalkSession): boolean {
  const { undoDepth, redoDepth } = session.editor.snapshot().history;
  return undoDepth === 0 && redoDepth === 0;
}

async function clickedAt(session: WalkSession, [x, z]: Ground): Promise<void> {
  const { editor, backend } = session;
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await settled(editor);
  editor.chooseItem(null);
}

async function placed(session: WalkSession, item: string, at: Ground, turns: number) {
  const { editor } = session;
  await chosen(editor, item);
  for (let turn = 0; turn < turns; turn++) editor.rotate(0);
  await clickedAt(session, at);
}

async function exportedWorld(session: WalkSession) {
  const exported = await session.editor.exportWorld();
  exported.delivered();
  return exported;
}

const REFUSED = new WeakSet<WalkSession>();

async function leftForCopy(session: WalkSession, bytes: Uint8Array, fileName: string) {
  const { editor } = session;
  const first = editor.snapshot().world?.id ?? null;
  if (!(await editor.importWorld(bytes, fileName))) {
    REFUSED.add(session);
    return;
  }
  await settled(editor);
  const copy = editor.snapshot().world?.id ?? null;
  if (first !== null && copy !== first) await editor.deleteWorld(first);
}

function withStray(files: ReadonlyMap<string, Uint8Array>, placement: number) {
  const entries: ZipEntry[] = [];
  let strayed = false;
  for (const [name, bytes] of files) {
    if (strayed || !name.startsWith(SHARDS_FOLDER)) {
      entries.push({ name, bytes });
      continue;
    }
    const shard = JSON.parse(new TextDecoder().decode(bytes)) as {
      placements?: Array<{ ref?: unknown }>;
    };
    const records = shard.placements ?? [];
    const record = records[placement % Math.max(1, records.length)];
    if (record === undefined) {
      entries.push({ name, bytes });
      continue;
    }
    record.ref = STRAY_PART;
    strayed = true;
    entries.push({ name, bytes: new TextEncoder().encode(JSON.stringify(shard)) });
  }
  return strayed ? writeStoredZip(entries) : null;
}

async function apply(session: WalkSession, step: LibraryStep): Promise<void> {
  const { editor } = session;
  REFUSED.delete(session);
  switch (step.op) {
    case "import": {
      const item = await imported(session, step.file, step.version);
      if (item !== null) await placed(session, item, step.at, step.turns);
      return;
    }
    case "update": {
      const item = await imported(session, step.file, step.version);
      if (item === null) return;
      editor.replacePlacedCopies(item, 0);
      await settled(editor);
      return;
    }
    case "decline":
      await imported(session, step.file, step.version);
      editor.dismissModuleUpdate();
      return;
    case "owned-parts": {
      const item = ownModels(session)[step.model];
      if (item !== undefined) await placed(session, item, step.at, step.turns);
      return;
    }
    case "swap": {
      const models = ownModels(session);
      const from = models[step.from];
      const to = models[step.to];
      if (from === undefined || to === undefined) return;
      editor.chooseItem(null);
      editor.replaceCopiesWith(from, to, 0);
      await settled(editor);
      return;
    }
    case "take-out": {
      const whole = platformCopies(session)[step.copy];
      if (whole === undefined) return;
      editor.chooseItem(null);
      editor.selectPlacements([whole.key]);
      const primary = editor.snapshot().selection?.primary;
      const pieces = primary?.kind === "model" ? (primary.assembly?.children ?? []) : [];
      const piece = pieces[step.piece % Math.max(1, pieces.length)];
      if (piece === undefined) return;
      editor.selectInAssembly(piece.node);
      await editor.takeOutSelected(0);
      await settled(editor);
      return;
    }
    case "kit": {
      const all = copies(session);
      editor.chooseItem(null);
      editor.selectPlacements(step.copies.flatMap((index) => all[index]?.key ?? []));
      if (editor.snapshot().selection === null) return;
      const earlier = new Set(editor.snapshot().kits.map((kit) => kit.id));
      await editor.saveKit(step.name, "personal");
      const kit = editor.snapshot().kits.find((saved) => !earlier.has(saved.id));
      if (kit === undefined) return;
      if (await editor.placeKit(kit.id)) {
        await settled(editor);
        await clickedAt(session, step.at);
      }
      editor.chooseItem(null);
      await editor.removeKit(kit.id);
      return;
    }
    case "import-layout": {
      if (!(await editor.importLayoutFile({ name: LAYOUT, bytes: layoutFile() }))) return;
      await snapshotWhen(editor, (snapshot) => snapshot.studChecks === 0);
      await clickedAt(session, step.at);
      return;
    }
    case "add-world": {
      const exported = await exportedWorld(session);
      if (!(await editor.addToWorld({ name: exported.fileName, bytes: exported.bytes }))) return;
      await settled(editor);
      await clickedAt(session, step.at);
      return;
    }
    case "new-world": {
      const first = editor.snapshot().world?.id ?? null;
      if (first === null || !(await editor.newWorld(step.name))) {
        REFUSED.add(session);
        return;
      }
      await settled(editor);
      const second = editor.snapshot().world?.id ?? null;
      await editor.openWorld(first);
      await settled(editor);
      if (second !== null && second !== first) await editor.deleteWorld(second);
      return;
    }
    case "import-world": {
      const exported = await exportedWorld(session);
      await leftForCopy(session, exported.bytes, exported.fileName);
      return;
    }
    case "stray": {
      const exported = await exportedWorld(session);
      const files = await readZip(exported.bytes);
      const strayed = files.ok ? withStray(files.value, step.placement) : null;
      if (strayed === null) REFUSED.add(session);
      else await leftForCopy(session, strayed, exported.fileName);
      return;
    }
    case "remove-unloaded": {
      const record = unloadedRecords(session)[step.record];
      if (record === undefined || !historyIsEmpty(session)) {
        REFUSED.add(session);
        return;
      }
      editor.removeUnloaded(record.id);
      await settled(editor);
      return;
    }
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function next(session: WalkSession, random: () => number): LibraryStep | null {
  const snapshot = session.editor.snapshot();
  const placedCopies = copies(session);
  const some = placedCopies.length > 0 ? pick(placedCopies, random) : null;
  const at: Ground =
    some !== null && random() < 0.5
      ? [some.x + pick([-8, -4, 4, 8], random) * STUD, some.z + pick([-8, 0, 8], random) * STUD]
      : spot(random);
  const file = pick([SHED, PLATFORM], random);
  const version = below(random, VERSIONS);
  const strays = snapshot.unloaded.length;
  const roll = random();
  if (strays > 0 && historyIsEmpty(session) && roll < 0.7) {
    return { op: "remove-unloaded", record: below(random, strays) };
  }
  if (roll < 0.2) return { op: "import", file, version, at, turns: below(random, 4) };
  if (roll < 0.34) return { op: "update", file, version };
  if (roll < 0.37) return { op: "decline", file, version };
  const models = ownModels(session);
  if (roll < 0.45 && models.length > 0) {
    return { op: "owned-parts", model: below(random, models.length), at, turns: below(random, 4) };
  }
  if (roll < 0.53 && some !== null && models.length > 1) {
    const from = Math.max(0, models.indexOf(some.item));
    return { op: "swap", from, to: (from + 1 + below(random, models.length - 1)) % models.length };
  }
  if (roll < 0.66) {
    const whole = platformCopies(session).length;
    if (whole === 0) return { op: "import", file: PLATFORM, version, at, turns: 0 };
    return { op: "take-out", copy: below(random, whole), piece: below(random, 3) };
  }
  if (roll < 0.74 && placedCopies.length > 0) {
    const count = 1 + below(random, Math.min(3, placedCopies.length));
    const picked = new Set<number>();
    while (picked.size < count) picked.add(below(random, placedCopies.length));
    return {
      op: "kit",
      copies: [...picked].toSorted((a, b) => a - b),
      name: pick(KIT_NAMES, random),
      at,
    };
  }
  if (roll < 0.79) return { op: "import-layout", at };
  if (roll < 0.86 && snapshot.placements > 0 && snapshot.placements <= MOST_COMBINED) {
    return { op: "add-world", at: [at[0] + pick([-FAR, FAR], random), at[1]] };
  }
  if (roll < 0.9) return { op: "new-world", name: pick(WORLD_NAMES, random) };
  if (roll < 0.95) return { op: "import-world" };
  if (placedCopies.length > 0 && strays < MOST_STRAYS) {
    return { op: "stray", placement: below(random, placedCopies.length) };
  }
  return null;
}

export const LIBRARY_WALK: WalkFamily = {
  name: "library",
  weight: 3,
  async prepare() {},
  next,
  async apply(session, step) {
    if (!isLibraryStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live(session) {
    const { editor } = session;
    return {
      leftOut: editor
        .bomInput({ kind: "world" })
        .leftOut.map((piece) => `${piece.layout}: ${piece.name}: ${piece.reason}`)
        .toSorted(),
      unloaded: unloadedRecords(session).map((record) => [record.label, record.what, record.at]),
    };
  },
  outsideHistory(session) {
    const snapshot = session.editor.snapshot();
    const brought = broughtIn(session);
    return {
      world: snapshot.world?.name ?? null,
      ownModels: snapshot.catalog
        .flatMap((item) => (brought.has(item.id) ? [`${item.id} ${item.label}`] : []))
        .toSorted(),
      kits: snapshot.kits.map((kit) => kit.name).toSorted(),
    };
  },
  nature(step, session) {
    return isLibraryStep(step) && !REFUSED.has(session) ? NATURES[step.op] : null;
  },
};
