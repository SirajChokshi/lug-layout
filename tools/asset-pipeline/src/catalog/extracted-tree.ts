import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ownerPid, removeAbandoned } from "./run-directory.ts";

const TREE_KEY_HEX = 16;
const ARCHIVE_TREE = /-[0-9a-f]{16}$/u;
const STAGING_INFIX = ".extracting-";
const LINKING_INFIX = ".linking-";
const REPLACED_SUFFIX = ".replaced";
const TREE_MODE = 0o755;

export interface ArchiveTree {
  readonly link: string;
  readonly tree: string;
}

export function archiveTree(link: string, archiveSha256: string): ArchiveTree {
  return { link, tree: `${link}-${archiveSha256.slice(0, TREE_KEY_HEX)}` };
}

async function present(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

function scratchOwner(name: string, entry: string): number | null {
  const staging = entry.indexOf(STAGING_INFIX);
  if (staging >= 0) {
    const tree = entry.slice(0, staging);
    if (!tree.startsWith(`${name}-`) || !ARCHIVE_TREE.test(tree)) return null;
    return ownerPid(entry.slice(staging + STAGING_INFIX.length));
  }
  return entry.startsWith(`${name}${LINKING_INFIX}`)
    ? ownerPid(entry.slice(name.length + LINKING_INFIX.length))
    : null;
}

export async function stagingFor({ link, tree }: ArchiveTree): Promise<string | null> {
  await mkdir(dirname(tree), { recursive: true });
  await removeAbandoned(dirname(link), (entry) => scratchOwner(basename(link), entry));
  if (await present(tree)) return null;
  const staging = await mkdtemp(`${tree}${STAGING_INFIX}${process.pid}-`);
  await chmod(staging, TREE_MODE);
  return staging;
}

export async function discardStaging(staging: string): Promise<void> {
  await rm(staging, { recursive: true, force: true });
}

async function settle(staging: string, tree: string): Promise<void> {
  try {
    await rename(staging, tree);
  } catch (error) {
    await discardStaging(staging);
    if (!(await present(tree))) throw error;
  }
}

async function pointAt(link: string, tree: string): Promise<void> {
  const target = basename(tree);
  if ((await readlink(link).catch(() => null)) === target) return;
  const staged = `${link}${LINKING_INFIX}${process.pid}-${randomUUID()}`;
  await symlink(target, staged, "junction");
  try {
    await rename(staged, link);
  } catch {
    await rename(link, `${link}.${randomUUID()}${REPLACED_SUFFIX}`).catch(() => undefined);
    await rename(staged, link);
  }
}

async function removeOtherTrees(link: string, tree: string): Promise<void> {
  const name = basename(link);
  const parent = dirname(link);
  for (const entry of await readdir(parent)) {
    const replaced = entry.startsWith(`${name}.`) && entry.endsWith(REPLACED_SUFFIX);
    const otherArchive =
      entry.startsWith(`${name}-`) && ARCHIVE_TREE.test(entry) && entry !== basename(tree);
    if (replaced || otherArchive) await rm(join(parent, entry), { recursive: true, force: true });
  }
}

export async function publishTree(extracted: ArchiveTree, staging: string | null): Promise<void> {
  if (staging !== null) await settle(staging, extracted.tree);
  await pointAt(extracted.link, extracted.tree);
  await removeOtherTrees(extracted.link, extracted.tree);
}
