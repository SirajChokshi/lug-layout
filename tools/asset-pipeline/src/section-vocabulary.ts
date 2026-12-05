import {
  CONNECTIVITY_LICENSE,
  SectionVocabulary,
  SectionVocabularyFile,
  type CatalogSourceUse,
  type GithubArchive,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { lstat, mkdtemp, readdir, readlink, rename, rm, symlink } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { readTarGz } from "./catalog/tar.ts";
import type { CatalogLock } from "./fetch-ldraw.ts";

export const CONNECTOR_SOURCE_USE: CatalogSourceUse = "connectors";
const SHADOW_EXTENSION = ".dat";
const APPLE_DOUBLE_PREFIX = "._";
const MAC_METADATA_DIRECTORY = "__MACOSX";
export const SHADOW_AUTHORS = "Roland Melkert and the LDCad Shadow Library contributors";

export interface PinnedShadowArchive {
  readonly name: string;
  readonly file: string;
  readonly sha256: string;
  readonly source: GithubArchive;
}

export function pinnedShadowArchive(catalog: CatalogLock): PinnedShadowArchive {
  const archives = Object.entries(catalog).flatMap(([name, entry]) => {
    const { source } = entry;
    if (entry.use !== CONNECTOR_SOURCE_USE || source.kind !== "github-archive") return [];
    return Object.entries(entry.files).map(([file, sha256]) => ({ name, file, sha256, source }));
  });
  const [archive, ...others] = archives;
  if (archive === undefined || others.length > 0) {
    throw new Error(
      `ldraw.lock.json must pin exactly one ${CONNECTOR_SOURCE_USE} archive; it pins ${archives.length}. Run fetch-ldraw`,
    );
  }
  return archive;
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function macMetadata(entryPath: string): boolean {
  return (
    basename(entryPath).startsWith(APPLE_DOUBLE_PREFIX) ||
    entryPath.split("/").includes(MAC_METADATA_DIRECTORY)
  );
}

function shadowFile(entryPath: string): boolean {
  return extname(entryPath).toLowerCase() === SHADOW_EXTENSION && !macMetadata(entryPath);
}

function repositoryPath(entryPath: string): string | undefined {
  const slash = entryPath.indexOf("/");
  return slash < 0 ? undefined : entryPath.slice(slash + 1);
}

const ARCHIVE_TREE_HEX = 16;
const ARCHIVE_TREE = /-[0-9a-f]{16}$/u;

async function present(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

async function treeFiles(directory: string): Promise<number> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).length;
}

async function extractTree(archivePath: string, tree: string): Promise<void> {
  const staging = await mkdtemp(`${tree}.extracting-`);
  try {
    let files = 0;
    await readTarGz(archivePath, shadowFile, (entryPath, bytes) => {
      const path = repositoryPath(entryPath);
      if (path === undefined) return;
      const target = join(staging, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      files++;
    });
    if (files === 0) throw new Error(`${archivePath} holds no shadow files`);
    await rename(staging, tree);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    if (!(await present(tree))) throw error;
  }
}

async function pointAt(link: string, tree: string): Promise<void> {
  if ((await readlink(link).catch(() => null)) === tree) return;
  const staging = `${link}.${process.pid}.${randomUUID()}.linking`;
  await symlink(tree, staging, "junction");
  try {
    await rename(staging, link);
  } catch {
    await rename(link, `${link}.${randomUUID()}.replaced`).catch(() => undefined);
    await rename(staging, link);
  }
}

async function removeOtherTrees(directory: string, tree: string): Promise<void> {
  const name = basename(directory);
  for (const entry of await readdir(dirname(directory))) {
    const stale = entry.startsWith(`${name}.`) && entry.endsWith(".replaced");
    const otherArchive =
      entry.startsWith(`${name}-`) && ARCHIVE_TREE.test(entry) && entry !== basename(tree);
    if (stale || otherArchive) {
      await rm(join(dirname(directory), entry), { recursive: true, force: true });
    }
  }
}

export async function extractShadowArchive(
  archivePath: string,
  sha256: string,
  directory: string,
): Promise<number> {
  const actual = await fileSha256(archivePath);
  if (actual !== sha256) {
    throw new Error(`${archivePath} has SHA-256 ${actual}, ldraw.lock.json pins ${sha256}`);
  }
  const tree = `${directory}-${sha256.slice(0, ARCHIVE_TREE_HEX)}`;
  if (!(await present(tree))) await extractTree(archivePath, tree);
  await pointAt(directory, tree);
  await removeOtherTrees(directory, tree);
  return treeFiles(tree);
}

export function shadowVocabularyAttribution(source: GithubArchive): string {
  return `Section sizes and lengths derived from the LDCad Shadow Library by ${SHADOW_AUTHORS}, github.com/${source.repo} at ${source.commit}, ${CONNECTIVITY_LICENSE}`;
}

export function sectionVocabularyFile(
  archive: PinnedShadowArchive,
  derived: unknown,
): SectionVocabularyFile {
  const vocabulary = decodedOrThrow(decode(SectionVocabulary, derived), "derived vocabulary");
  return decodedOrThrow(
    decode(SectionVocabularyFile, {
      source: archive.source,
      archive: { file: archive.file, sha256: archive.sha256 },
      license: CONNECTIVITY_LICENSE,
      attribution: [shadowVocabularyAttribution(archive.source)],
      ...vocabulary,
    }),
    "section vocabulary",
  );
}
