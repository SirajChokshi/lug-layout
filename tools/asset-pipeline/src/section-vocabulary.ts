import {
  CONNECTIVITY_LICENSE,
  SectionVocabulary,
  SectionVocabularyFile,
  type CatalogSourceUse,
  type GithubArchive,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { archiveTree, discardStaging, publishTree, stagingFor } from "./catalog/extracted-tree.ts";
import { readTarGz } from "./catalog/tar.ts";
import {
  catalogSourceDirectory,
  restoreFiles,
  type CatalogLock,
  type InputLock,
} from "./fetch-ldraw.ts";
import { bundleFiles } from "./publish.ts";

const CONNECTOR_SOURCE_USE: CatalogSourceUse = "connectors";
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

async function extractInto(archivePath: string, staging: string): Promise<void> {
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
  const extracted = archiveTree(directory, sha256);
  const staging = await stagingFor(extracted);
  if (staging !== null) {
    try {
      await extractInto(archivePath, staging);
    } catch (error) {
      await discardStaging(staging);
      throw error;
    }
  }
  await publishTree(extracted, staging);
  return (await bundleFiles(extracted.tree)).length;
}

export async function restoreShadowArchive(
  lock: InputLock,
  catalogRoot: string,
  out: string,
): Promise<PinnedShadowArchive> {
  if (lock.catalog === undefined) throw new Error("ldraw.lock.json has no catalog sources");
  const archive = pinnedShadowArchive(lock.catalog);
  const { file, sha256 } = archive;
  const directory = catalogSourceDirectory(catalogRoot, archive.name);
  await restoreFiles(archive.source, { [file]: sha256 }, directory);
  await extractShadowArchive(join(directory, file), sha256, out);
  return archive;
}

function shadowVocabularyAttribution(source: GithubArchive): string {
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
