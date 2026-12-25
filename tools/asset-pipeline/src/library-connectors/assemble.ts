import {
  CONNECTIVITY_LICENSE,
  ConnectorRecordFile,
  LIBRARY_CONNECTORS_FORMAT,
  LIBRARY_CONNECTORS_INDEX_FILE,
  LibraryConnectorsIndex,
  type BundleSource,
  type ConnectorIndexFile,
  type ConnectorPackage,
  type GithubArchive,
  type GithubMirror,
  type LibraryConnectorsPack,
  type LibraryConnectorsPin,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { replaceDirectory } from "../catalog/run-directory.ts";
import { byCodePoints } from "../code-point-order.ts";
import { connectorPackageIssues } from "../connector-license.ts";
import { contentAddressedName } from "../publish.ts";
import { writeRecordPacks, type RecordPackGroups } from "../library-bake/record-packs.ts";

export const LIBRARY_CONNECTORS_PIN = "tools/asset-pipeline/library-connectors.json";
export const LIBRARY_CONNECTORS_OUT = "tools/asset-pipeline/dist/library-connectors";
const SHADOW_AUTHORS = "Roland Melkert and the LDCad Shadow Library contributors";
export const PATCH_ATTRIBUTION =
  "Brick Railroad shadow patches (tools/asset-pipeline/shadow-patches), CC BY-SA 4.0";
const PACKAGES: ReadonlyArray<ConnectorPackage> = ["connectivity", "connectors"];
const INDEX_FILES: Readonly<Record<ConnectorPackage, string>> = {
  connectivity: "connectivity-index.json",
  connectors: "connector-index.json",
};
const LISTING = /^parts-\d+-of-\d+\.jsonl$/u;

const PartListing = v.object({
  part: v.string(),
  path: v.string(),
  license: v.string(),
  connectivity: v.nullable(v.string()),
  connectors: v.nullable(v.string()),
});
type PartListing = v.InferOutput<typeof PartListing>;

export interface LibraryConnectorsInputs {
  readonly build: string;
  readonly out: string;
  readonly ldraw: GithubMirror;
  readonly shadow: GithubArchive;
  readonly sectionVocabulary: string;
  readonly packs: RecordPackGroups;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function shadowLibraryAttribution(shadow: GithubArchive): string {
  return `LDCad Shadow Library by ${SHADOW_AUTHORS}, github.com/${shadow.repo} at ${shadow.commit}, ${CONNECTIVITY_LICENSE}`;
}

async function listings(build: string): Promise<PartListing[]> {
  const files = (await readdir(build)).filter((name) => LISTING.test(name)).toSorted();
  if (files.length === 0) throw new Error(`${build} has no part listings`);
  const parts: PartListing[] = [];
  for (const file of files) {
    for (const line of (await readFile(join(build, file), "utf8")).split("\n")) {
      if (line === "") continue;
      parts.push(decodedOrThrow(decode(PartListing, JSON.parse(line)), file));
    }
  }
  return parts.toSorted((a, b) => byCodePoints(a.part, b.part));
}

async function writeAddressed(out: string, file: string, value: unknown): Promise<string> {
  const text = JSON.stringify(value);
  const name = contentAddressedName(file, sha256(text));
  await writeFile(join(out, name), text);
  return name;
}

function writePacks(
  out: string,
  groups: RecordPackGroups,
  records: Readonly<Record<ConnectorPackage, ReadonlyMap<string, ConnectorRecordFile>>>,
  listed: ReadonlySet<string>,
): Promise<Pick<LibraryConnectorsIndex, "packs">> {
  const packed = async (ids: ReadonlyArray<string>): Promise<Uint8Array> => {
    const pack: LibraryConnectorsPack = {
      parts: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            connectivity: records.connectivity.get(id) ?? null,
            connectors: records.connectors.get(id) ?? null,
          },
        ]),
      ),
    };
    return new TextEncoder().encode(JSON.stringify(pack));
  };
  const outside = Object.entries(groups).map(
    ([name, { outsideBundle }]) => [name, outsideBundle.filter((id) => listed.has(id))] as const,
  );
  return writeRecordPacks(out, ".json", outside, packed);
}

export async function assembleLibraryConnectors(
  inputs: LibraryConnectorsInputs,
): Promise<LibraryConnectorsPin> {
  return replaceDirectory(inputs.out, (staging) => assembleInto(staging, inputs));
}

async function assembleInto(
  out: string,
  inputs: LibraryConnectorsInputs,
): Promise<LibraryConnectorsPin> {
  const { build, ldraw, shadow, sectionVocabulary, packs } = inputs;
  for (const pkg of PACKAGES) await mkdir(join(out, pkg), { recursive: true });
  const parts = await listings(build);
  const entries: Record<ConnectorPackage, Record<string, { file: string } | null>> = {
    connectivity: {},
    connectors: {},
  };
  const records: Record<ConnectorPackage, Map<string, ConnectorRecordFile>> = {
    connectivity: new Map(),
    connectors: new Map(),
  };
  const faces: Record<ConnectorPackage, number> = { connectivity: 0, connectors: 0 };
  const partLicenses = new Set<string>();
  let partsWithPieces = 0;
  for (const listing of parts) {
    let pieced = false;
    for (const pkg of PACKAGES) {
      const file = listing[pkg];
      if (file === null) {
        entries[pkg][listing.part] = null;
        continue;
      }
      const raw: unknown = JSON.parse(await readFile(join(build, file), "utf8"));
      const written =
        pkg === "connectors" && typeof raw === "object" ? { ...raw, sectionVocabulary } : raw;
      const record = decodedOrThrow(decode(ConnectorRecordFile, written), file);
      if (pkg === "connectors") partLicenses.add(record.license);
      entries[pkg][listing.part] = { file: await writeAddressed(out, file, written) };
      records[pkg].set(listing.part, record);
      faces[pkg] += record.faces.gender.length;
      pieced ||= record.faces.piece.some((piece) => piece > 0);
    }
    if (pieced) partsWithPieces++;
  }
  const shadowSource: BundleSource = {
    kind: "github-mirror",
    repo: shadow.repo,
    commit: shadow.commit,
    root: shadow.root,
  };
  const indexes: Record<ConnectorPackage, ConnectorIndexFile> = {
    connectivity: {
      package: "connectivity",
      licenses: [CONNECTIVITY_LICENSE],
      attribution: [shadowLibraryAttribution(shadow), PATCH_ATTRIBUTION],
      source: shadowSource,
      parts: entries.connectivity,
    },
    connectors: {
      package: "connectors",
      licenses: [...partLicenses].toSorted(),
      attribution: [],
      sectionVocabulary,
      source: ldraw,
      parts: entries.connectors,
    },
  };
  const issues = PACKAGES.flatMap((pkg) =>
    connectorPackageIssues(pkg, indexes[pkg], records[pkg], sectionVocabulary),
  );
  if (issues.length > 0) throw new Error(`library connector records: ${issues.join("; ")}`);
  const index = decodedOrThrow(
    decode(LibraryConnectorsIndex, {
      format: LIBRARY_CONNECTORS_FORMAT,
      ldraw,
      shadow,
      sectionVocabulary,
      connectivity: {
        file: await writeAddressed(out, INDEX_FILES.connectivity, indexes.connectivity),
      },
      connectors: { file: await writeAddressed(out, INDEX_FILES.connectors, indexes.connectors) },
      ...(await writePacks(out, packs, records, new Set(parts.map(({ part }) => part)))),
    }),
    LIBRARY_CONNECTORS_INDEX_FILE,
  );
  const text = `${JSON.stringify(index, null, 2)}\n`;
  await writeFile(join(out, LIBRARY_CONNECTORS_INDEX_FILE), text);
  await writeFile(
    join(out, contentAddressedName(LIBRARY_CONNECTORS_INDEX_FILE, sha256(text))),
    text,
  );
  return {
    index: { file: LIBRARY_CONNECTORS_INDEX_FILE, sha256: sha256(text) },
    parts: parts.length,
    records: {
      connectivity: records.connectivity.size,
      connectors: records.connectors.size,
    },
    faces,
    partsWithPieces,
  };
}
