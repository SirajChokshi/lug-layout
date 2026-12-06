import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readlink, rename, rm, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const TREE_KEY_HEX = 16;
const ARCHIVE_TREE = /-[0-9a-f]{16}$/u;
const STAGING_INFIX = ".extracting-";
const REPLACED_SUFFIX = ".replaced";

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

export async function stagingFor({ tree }: ArchiveTree): Promise<string | null> {
  if (await present(tree)) return null;
  await mkdir(dirname(tree), { recursive: true });
  return mkdtemp(`${tree}${STAGING_INFIX}`);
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
  const staged = `${link}.${process.pid}.${randomUUID()}.linking`;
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
