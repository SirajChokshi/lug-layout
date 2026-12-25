import {
  below,
  pick,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type VersionStep =
  | { readonly op: "version-save"; readonly name: string }
  | { readonly op: "version-compare"; readonly saved: number }
  | { readonly op: "version-stop" }
  | { readonly op: "version-delete"; readonly saved: number };

const VERSION_OPS: ReadonlySet<string> = new Set([
  "version-save",
  "version-compare",
  "version-stop",
  "version-delete",
]);
const NAMES = ["", "Before the show", "Mia's plan", "v3"];

interface Told {
  readonly added: number;
  readonly removed: number;
  readonly moved: number;
}

interface SavedVersion {
  readonly layout: string;
  readonly records: number;
  readonly told: Map<string, string>;
}

const SAVED = new WeakMap<object, Map<string, SavedVersion>>();

function isVersionStep(step: WalkStep): step is VersionStep {
  return VERSION_OPS.has(step.op);
}

function savedOf(session: WalkSession): Map<string, SavedVersion> {
  const known = SAVED.get(session.items);
  if (known) return known;
  const saved = new Map<string, SavedVersion>();
  SAVED.set(session.items, saved);
  return saved;
}

function keyOf(session: WalkSession, version: number): string {
  return `${session.editor.snapshot().world?.id} ${version}`;
}

function recordsIn({ editor }: WalkSession): number {
  const { placements, trains, unloaded } = editor.snapshot();
  return placements + editor.dump().laidTrack.length + trains.length + unloaded.length;
}

async function apply({ editor }: WalkSession, step: VersionStep): Promise<void> {
  switch (step.op) {
    case "version-save":
      await editor.saveVersion(step.name);
      return;
    case "version-compare":
    case "version-delete": {
      const { version } = editor.versions[step.saved] ?? {};
      if (version === undefined) return;
      if (step.op === "version-delete") await editor.removeVersion(version);
      else if (!(await editor.compareWithVersion(version))) {
        throw new Error(`version ${step.saved} can't be compared: ${editor.snapshot().fileError}`);
      }
      return;
    }
    case "version-stop":
      await editor.compareWithVersion(null);
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function next({ editor }: WalkSession, random: () => number): VersionStep {
  const { versions, comparison } = editor;
  const roll = random();
  if (versions.length === 0 || (roll < 0.3 && versions.length < editor.versionsLimit)) {
    return { op: "version-save", name: pick(NAMES, random) };
  }
  if (comparison !== null && roll < 0.5) return { op: "version-stop" };
  if (roll < 0.6) return { op: "version-delete", saved: below(random, versions.length) };
  return { op: "version-compare", saved: below(random, versions.length) };
}

function broken(session: WalkSession, layout: string): string | null {
  const saved = savedOf(session);
  const { versions, comparison } = session.editor;
  const here = new Set(versions.map(({ version }) => keyOf(session, version)));
  const world = keyOf(session, 0).split(" ")[0] ?? "";
  for (const key of saved.keys()) {
    if (key.startsWith(`${world} `) && !here.has(key)) saved.delete(key);
  }
  for (const key of here) {
    if (!saved.has(key)) saved.set(key, { layout, records: recordsIn(session), told: new Map() });
  }
  if (comparison === null) return null;
  const { version, added, removed, moved }: Told & { readonly version: number } = comparison;
  const compared = saved.get(keyOf(session, version));
  if (!compared) return `the comparison is with version ${version}, which isn't listed`;
  const told = `${added} added, ${removed} removed, ${moved} moved`;
  if (compared.layout === layout && added + removed + moved > 0) {
    return `the layout is as it was saved, but the comparison says ${told}`;
  }
  const more = recordsIn(session) - compared.records;
  if (added - removed !== more) {
    return `the layout has ${more} more records than the version, but the comparison says ${told}`;
  }
  const before = compared.told.get(layout);
  compared.told.set(layout, told);
  return before === undefined || before === told
    ? null
    : `the same layout compared as ${before} earlier, and now as ${told}`;
}

export const VERSION_WALK: WalkFamily = {
  name: "versions",
  weight: 1,
  async prepare() {},
  next,
  async apply(session, step) {
    if (!isVersionStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live() {
    return null;
  },
  outsideHistory: ({ editor }) => editor.versions.map(({ name }) => name),
  nature: (step) => (isVersionStep(step) ? { opensWorld: null, changesLibrary: true } : null),
  broken,
};
