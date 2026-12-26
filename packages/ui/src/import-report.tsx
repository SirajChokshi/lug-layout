import {
  ldrawColorText,
  MAIN_COLOR,
  type ImportReport,
  type OffLatticePart,
  type PartResolution,
  type RestTie,
  type StudioPart,
  type StudioReport,
} from "@brr/client";
import type { FileColor } from "@brr/schema/bundle";
import type { ReactNode } from "react";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const fileLdu = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 6,
  useGrouping: false,
  signDisplay: "negative",
});
const SHORT_COMMIT = 7;
const KIBIBYTE = 1024;

function commitOf(report: ImportReport): string {
  return `${report.mirror.repo}@${report.mirror.commit.slice(0, SHORT_COMMIT)}`;
}

type CustomPart = Extract<PartResolution, { kind: "custom" }>;
type InlineDifference = NonNullable<CustomPart["difference"]>;

function differenceText(difference: InlineDifference, official: string): string {
  if (!difference.colorsMatch) {
    return `The file's inline copy uses colours ${difference.inlineColors.join(", ")} where official ${official} uses ${difference.officialColors.join(", ")}.`;
  }
  if (difference.maxMeasuredDistanceLdu > difference.weldEpsilonLdu) {
    return `The file's inline copy differs from official ${official}: a point on one surface is ${difference.maxMeasuredDistanceLdu.toFixed(3)} LDU from the other (weld tolerance ${difference.weldEpsilonLdu} LDU).`;
  }
  return `The file's inline copy could not be proven to lie within the ${difference.weldEpsilonLdu} LDU weld of official ${official}.`;
}
type RefusedCustomPart = Extract<PartResolution, { kind: "customRefused" }>;

const CUSTOM_ORIGIN_TEXT: Readonly<Record<CustomPart["origin"], string>> = {
  mpd: "defined inside the file",
  inlineDiffers: "the file's own version of an official part number",
  studio: "a Studio CustomParts file",
};

function refusedCustomReason(part: RefusedCustomPart): string {
  const difference = part.difference ? `${differenceText(part.difference, part.official)} ` : "";
  return `${difference}${refusalText(part)}`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

function refusalText(part: RefusedCustomPart): string {
  const origin = `Custom part, ${CUSTOM_ORIGIN_TEXT[part.origin]}`;
  switch (part.gate) {
    case "unofficial":
      return `${origin}: it reaches ${part.path} in the LDraw library, which declares an Unofficial LDraw org, and library parts that do are drawn only from the allowlist.`;
    case "malformed":
      return `${origin}: refused before drawing: ${part.message}.`;
    case "tooLarge":
    case "empty":
      return `${origin}: not drawn: ${part.message}.`;
    case "unresolved":
    case "tooDeep":
    case "noStudRing":
      return `${origin}: it does not compile: ${sentence(part.message)}`;
    default: {
      const unhandled: never = part.gate;
      throw new Error(`unhandled custom part gate ${String(unhandled)}`);
    }
  }
}

function notDrawnReason(part: PartResolution, report: ImportReport): string | null {
  switch (part.kind) {
    case "bundle":
    case "compiled":
    case "custom":
      return null;
    case "customRefused":
      return refusedCustomReason(part);
    case "notInLibrary":
      return `Not in the official LDraw library at ${commitOf(report)}: unofficial, custom or unknown part${part.definedInline ? ". The file defines it inline, and nothing inside it is drawn" : ""}.`;
    case "missingSubfile":
      return `LDraw part found, but its sub-file ${part.missing} (used by ${part.from}) is not in the library.`;
    case "rejected":
      return `Rejected by the unofficial-part gate: ${part.path}.`;
    case "inlineDiffers":
      return differenceText(part, part.official);
    case "malformed":
      return `Refused before drawing: ${part.message}.`;
    case "tooLarge":
      return `Not drawn: ${part.message}.`;
    case "failed":
      return part.message;
    default: {
      const unhandled: never = part;
      throw new Error(`unhandled part resolution ${String(unhandled)}`);
    }
  }
}

function studioReason(part: StudioPart): string {
  const id =
    part.bricklinkIdSource === "studioMetadata"
      ? `Studio's BrickLink id ${part.bricklinkId}`
      : `BrickLink id ${part.bricklinkId}, read from Studio's file name`;
  switch (part.outcome.kind) {
    case "kept":
      return `${id} has no LDraw part in the crosswalk.`;
    case "bricklinkCrosswalk":
      return `${id} maps to ldraw:${part.outcome.ldraw}.`;
    case "crosswalkTargetMissing":
      return `${id} maps only to ldraw:${part.outcome.ldraw}, which is not in the pinned library.`;
    case "ambiguous":
      return `${id} has ${part.outcome.candidates.length} LDraw candidates (${part.outcome.candidates.join(", ")}), so nothing is substituted.`;
    case "custom":
      return "A Studio CustomParts file, drawn as a custom part.";
    default: {
      const unhandled: never = part.outcome;
      throw new Error(`unhandled Studio outcome ${JSON.stringify(unhandled)}`);
    }
  }
}

function studioPartFor(official: string, studio: StudioReport): StudioPart | undefined {
  return studio.parts.find((part) =>
    part.outcome.kind === "bricklinkCrosswalk"
      ? `${part.outcome.ldraw}.dat` === official
      : part.studio === official,
  );
}

const LISTED_LINES = 8;

function linesText(lines: ReadonlyArray<number>): string {
  const listed = lines.slice(0, LISTED_LINES).join(", ");
  const more = lines.length > LISTED_LINES ? ` and ${lines.length - LISTED_LINES} more` : "";
  return `${lines.length === 1 ? "Line" : "Lines"} ${listed}${more}`;
}

function StudioSummary({ studio }: { readonly studio: StudioReport }) {
  const sum = (kind: StudioPart["outcome"]["kind"]): number =>
    studio.parts
      .filter((part) => part.outcome.kind === kind)
      .reduce((total, part) => total + part.instances, 0);
  const rewritten = studio.parts.flatMap((part) =>
    part.outcome.kind === "bricklinkCrosswalk"
      ? [{ studio: part.studio, ldraw: part.outcome.ldraw, instances: part.instances }]
      : [],
  );
  return (
    <>
      <div>
        <dt>Studio file</dt>
        <dd>
          {studio.entry}
          {studio.studioVersion ? ` from Studio ${studio.studioVersion}` : ""},{" "}
          {integer.format(studio.convertedLines)} Studio part lines read as LDraw
        </dd>
      </div>
      {studio.unconvertedLines.length > 0 && (
        <div data-kind="unconvertedLines">
          <dt>Part lines not read</dt>
          <dd>
            {linesText(studio.unconvertedLines)}: Studio part lines that don&apos;t have the fields
            a part line needs, so those parts aren&apos;t in the model
          </dd>
        </div>
      )}
      <div>
        <dt>Mapped to LDraw</dt>
        <dd className="studio-mapping">
          {integer.format(sum("kept"))} instances kept under Studio&apos;s name,{" "}
          {integer.format(sum("bricklinkCrosswalk"))} renamed through the BrickLink crosswalk
          {rewritten.map((part) => (
            <span key={part.studio} className="studio-rewrite">
              {" "}
              <code>{part.studio}</code> → <code>ldraw:{part.ldraw}</code> ×{part.instances}
            </span>
          ))}
        </dd>
      </div>
    </>
  );
}

type ConnectorCounts = NonNullable<CustomPart["connectors"]>;

const SOURCE_ORDER = ["shadow", "patch", "primitive", "inferred"] as const;

const SOURCE_TEXT: Readonly<Record<(typeof SOURCE_ORDER)[number], string>> = {
  shadow: "from the LDCad shadow library",
  patch: "from the project's shadow patches",
  primitive: "from LDraw primitives",
  inferred: "inferred from geometry",
};

function connectorText(connectors: ConnectorCounts | null): string {
  if (connectors === null) return "no connectors";
  return `${integer.format(connectors.total)} connectors`;
}

function connectorTiers(connectors: ConnectorCounts | null): string | undefined {
  if (connectors === null || connectors.total === 0) return undefined;
  return SOURCE_ORDER.map(
    (source) => `${integer.format(connectors.bySource[source])} ${SOURCE_TEXT[source]}`,
  ).join(", ");
}

function instancesOfParts(instances: number, parts: number): string {
  return `${integer.format(instances)} ${instances === 1 ? "instance" : "instances"} of ${integer.format(parts)} ${parts === 1 ? "part" : "parts"}`;
}

function CustomParts({ parts }: { readonly parts: ReadonlyArray<CustomPart> }) {
  return (
    <>
      <h3 className="custom-heading">
        Custom parts:{" "}
        {instancesOfParts(
          parts.reduce((sum, part) => sum + part.instances, 0),
          parts.length,
        )}
      </h3>
      <ul className="custom-parts">
        {parts.map((part) => (
          <li key={part.partId} data-kind="custom" data-part={part.partId}>
            <span className="part-badge" data-badge="custom">
              custom
            </span>{" "}
            <code>{part.reference}</code> ×{part.instances}: {part.header.title || part.file}, by{" "}
            {part.header.author || "no author given"}, {part.header.license ?? "no licence"}
            {part.header.ldrawOrg ? `, ${part.header.ldrawOrg}` : ""};{" "}
            {CUSTOM_ORIGIN_TEXT[part.origin]}.{" "}
            {part.difference ? `${differenceText(part.difference, part.official)} ` : ""}
            <span
              title={connectorTiers(part.connectors)}
              data-kind="inferredConnectors"
              data-total={part.connectors?.total ?? 0}
              data-shadow={part.connectors?.bySource.shadow ?? 0}
              data-primitive={part.connectors?.bySource.primitive ?? 0}
              data-inferred={part.connectors?.bySource.inferred ?? 0}
              data-unverified={part.connectors?.unverified ?? 0}
            >
              {connectorText(part.connectors)}.
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

type TrackPart = ImportReport["track"][number];

function placedText(placed: TrackPart["placed"]): string {
  const counts = new Map<string, number>();
  for (const part of placed) counts.set(part, (counts.get(part) ?? 0) + 1);
  return [...counts].map(([part, count]) => `${count} × ${part}`).join(", ");
}

function gateText(gate: TrackPart["gate"]): string {
  const ridden = gate.filter((reason) => reason === null).length;
  const refused = gate.flatMap((reason, end) =>
    reason === null ? [] : [`end ${end + 1}: ${reason}`],
  );
  return [
    `a railway wheelset of the bundle's pool rides ${ridden} of its ${gate.length} end faces`,
    ...refused,
  ].join("; ");
}

function trackPartText(part: TrackPart): string {
  if (part.unreadable !== null) return `its own geometry can't be read: ${part.unreadable}.`;
  switch (part.outcome) {
    case "derived":
      return `a ${part.kind ?? "track"} piece derived at import from its own geometry, system ${part.system ?? "none"}, connectors unverified.`;
    case "placed":
      return `read as the catalog track its own file places, ${placedText(part.placed)}, each identified like a piece placed directly${part.refusal === null ? "" : `; not built as one piece: ${part.refusal}`}.`;
    case "none":
      return `not track: ${[part.refusal, part.gate.length > 0 ? gateText(part.gate) : null]
        .filter((text): text is string => text !== null)
        .join("; ")}.`;
    default: {
      const unknown: never = part.outcome;
      return unknown;
    }
  }
}

function TrackParts({ parts }: { readonly parts: ImportReport["track"] }) {
  return (
    <>
      <h3>
        Track read from the parts' own geometry: {parts.length}{" "}
        {parts.length === 1 ? "part" : "parts"}
      </h3>
      <ul className="track-parts">
        {parts.map((part) => (
          <li
            key={part.partId}
            data-kind="track"
            data-part={part.partId}
            data-outcome={part.outcome}
          >
            <code>{part.partId}</code>: {trackPartText(part)}
          </li>
        ))}
      </ul>
    </>
  );
}

const OPAQUE_ALPHA = 255;

function edgeText(color: FileColor): string {
  return color.edge === null
    ? "; its EDGE isn't given as an #RRGGBB value, so its edges are drawn uncoloured"
    : "";
}

function unreadMaterialText(color: FileColor): string {
  return color.unreadMaterial === undefined
    ? ""
    : `; its MATERIAL "${color.unreadMaterial}" isn't one LDraw defines (GLITTER or SPECKLE with a VALUE and FRACTION, GLITTER with a VFRACTION too, or FABRIC), so it's drawn without that material`;
}

function fileColorText(color: FileColor): string {
  const named = `${color.name} (${ldrawColorText(color.code)}) ×${integer.format(color.instances)}`;
  const drawn =
    color.alpha === OPAQUE_ALPHA
      ? `drawn in ${color.value}`
      : `drawn in ${color.value} at alpha ${color.alpha}, translucent`;
  return `${named}: ${drawn}, as the file defines it${edgeText(color)}${unreadMaterialText(color)}`;
}

function FileColors({ colors }: { readonly colors: ReadonlyArray<FileColor> }) {
  return (
    <div data-kind="fileColors">
      <dt>Colours the file defines</dt>
      <dd>
        {colors.map((color) => (
          <div key={`${color.section}-${color.code}-${color.name}`} data-code={color.code}>
            {fileColorText(color)}
          </div>
        ))}
      </dd>
    </div>
  );
}

function UnknownPartColors({ parts }: { readonly parts: ReadonlyArray<CustomPart> }) {
  return (
    <div data-kind="unknownPartColors">
      <dt>Unknown colours in custom parts</dt>
      <dd>
        {parts.flatMap((part) =>
          part.unknownColors.map((code) => (
            <div key={`${part.partId}-${code}`} data-code={code}>
              <code>{ldrawColorText(code)}</code> in <code>{part.reference}</code> ×
              {integer.format(part.instances)}: not in LDConfig and not defined in the file, so
              it&apos;s drawn in the part&apos;s own colour
            </div>
          )),
        )}
      </dd>
    </div>
  );
}

function mainColorText(instances: number): string {
  const one = instances === 1;
  return `${one ? "this line uses" : "these lines use"} the main colour (${MAIN_COLOR}), which nothing in the file sets, so ${one ? "it's" : "they're"} drawn in LDraw's default main colour and can't be listed in a real colour. Give ${one ? "it" : "them"} a colour in the file.`;
}

function MainColorParts({ parts }: { readonly parts: ImportReport["mainColorParts"] }) {
  const instances = parts.reduce((sum, part) => sum + part.instances, 0);
  return (
    <div data-kind="mainColor">
      <dt>No colour of their own</dt>
      <dd>
        {parts.map((part, index) => (
          <span key={part.part}>
            {index > 0 ? ", " : ""}
            <code>{part.part}</code> ×{integer.format(part.instances)}
          </span>
        ))}
        : {mainColorText(instances)}
      </dd>
    </div>
  );
}

function unknownColorText(studio: StudioReport | null): string {
  const studioNote = studio
    ? " It is a Studio colour code and the file carries no RGB for it."
    : "";
  return `: not in LDConfig, so these instances are not drawn.${studioNote}`;
}

interface OffLatticeGroup {
  readonly part: string;
  readonly at: ReadonlyArray<OffLatticePart["at"]>;
}

const PART_FILE_EXTENSION = /\.dat$/iu;

function byPart(parts: ReadonlyArray<OffLatticePart>): ReadonlyArray<OffLatticeGroup> {
  const groups = new Map<string, Array<OffLatticePart["at"]>>();
  for (const { part, at } of parts) {
    const positions = groups.get(part);
    if (positions) positions.push(at);
    else groups.set(part, [at]);
  }
  return [...groups]
    .map(([part, at]) => ({ part, at }))
    .toSorted((a, b) => b.at.length - a.at.length || a.part.localeCompare(b.part));
}

function OffLatticeParts({ parts }: { readonly parts: ReadonlyArray<OffLatticePart> }) {
  return (
    <div data-kind="offLattice">
      <dt>Off the lattice</dt>
      <dd>
        {integer.format(parts.length)} {parts.length === 1 ? "part" : "parts"}, left where the file
        puts {parts.length === 1 ? "it" : "them"}:
        {byPart(parts).map(({ part, at }) => (
          <details key={part} data-part={part}>
            <summary>
              <code>{part.replace(PART_FILE_EXTENSION, "")}</code> × {integer.format(at.length)}
            </summary>
            {at.map((position, index) => (
              <div key={index}>{position.map((ldu) => fileLdu.format(ldu)).join(", ")}</div>
            ))}
          </details>
        ))}
      </dd>
    </div>
  );
}

const TIED_VOTERS: Readonly<Record<RestTie["voters"], string>> = {
  footing: "what it stands on splits",
  uprightStuds: "nothing seats at its underside, and its upright studs split",
};

function RestTieRow({ tie }: { readonly tie: RestTie }) {
  return (
    <div data-kind="restTie">
      <dt>Rest height</dt>
      <dd>
        Tie: {TIED_VOTERS[tie.voters]} between {integer.format(tie.offsets)} offsets from the 1/16
        LDU grid, {integer.format(tie.studs)} {tie.studs === 1 ? "stud" : "studs"} each; it rests
        where the file puts it
      </dd>
    </div>
  );
}

function uniqueText(values: ReadonlyArray<string | null>): string {
  return [...new Set(values.filter((v): v is string => v !== null && v !== ""))].join("; ");
}

export function ImportReportDetails({
  report,
  studio,
  offLattice = [],
  restTie = null,
  refused,
  children,
}: {
  readonly report: ImportReport;
  readonly studio: StudioReport | null;
  readonly offLattice?: ReadonlyArray<OffLatticePart>;
  readonly restTie?: RestTie | null;
  readonly refused: boolean;
  readonly children?: ReactNode;
}) {
  const custom = report.parts.filter((p): p is CustomPart => p.kind === "custom");
  const notDrawn = report.parts.flatMap((part) => {
    const reason = notDrawnReason(part, report);
    if (reason === null) return [];
    const studioPart =
      part.kind !== "customRefused" && studio && studioPartFor(part.official, studio);
    return [{ part, reason: studioPart ? `${reason} ${studioReason(studioPart)}` : reason }];
  });
  const notDrawnInstances = notDrawn.reduce((sum, { part }) => sum + part.instances, 0);
  const hasLooseGeometry = report.looseGeometry.length > 0;
  const [first] = report.sections;
  const title = first?.title || first?.name || report.fileName;
  return (
    <section className="module-report" data-file={report.fileName}>
      <h2>{report.fileName}</h2>
      <p className="module-title">{title}</p>
      <dl>
        <div>
          <dt>Authors</dt>
          <dd>{uniqueText(report.sections.map((s) => s.author)) || "none given"}</dd>
        </div>
        <div>
          <dt>Section licenses</dt>
          <dd>{uniqueText(report.sections.map((s) => s.license)) || "none given"}</dd>
        </div>
        {children}
        {studio && <StudioSummary studio={studio} />}
        <div>
          <dt>Instances drawn</dt>
          <dd>
            {integer.format(refused ? 0 : report.drawnInstanceCount)} of{" "}
            {integer.format(report.instanceCount)}
          </dd>
        </div>
        <div>
          <dt>Unique parts</dt>
          <dd>
            {[
              integer.format(report.parts.length),
              ...(custom.length > 0 ? [`${integer.format(custom.length)} custom`] : []),
              ...(notDrawn.length > 0 ? [`${integer.format(notDrawn.length)} not drawn`] : []),
            ].join(", ")}
          </dd>
        </div>
        {report.flexiblePaths.length > 0 && (
          <div data-kind="flexiblePaths">
            <dt>Flexible paths</dt>
            <dd>
              {report.flexiblePaths.map((path, index) => (
                <div key={`${path.label}-${index}`}>
                  {path.label || "Flexible path"}
                  {path.unverified ? ": rebuilt from unverified donor shapes" : ""}
                  {path.provenance.length > 0 ? ` (${path.provenance.join("; ")})` : ""}
                </div>
              ))}
            </dd>
          </div>
        )}
        {report.fileColors.length > 0 && <FileColors colors={report.fileColors} />}
        {custom.some((part) => part.unknownColors.length > 0) && (
          <UnknownPartColors parts={custom} />
        )}
        {report.mainColorParts.length > 0 && <MainColorParts parts={report.mainColorParts} />}
        {restTie && <RestTieRow tie={restTie} />}
        {offLattice.length > 0 && <OffLatticeParts parts={offLattice} />}
        {(report.omrErrata?.length ?? 0) > 0 && (
          <div data-kind="omrErrata">
            <dt>Modified from OMR</dt>
            <dd>
              {[...new Set((report.omrErrata ?? []).map((erratum) => erratum.summary))].map(
                (summary) => (
                  <div key={summary}>{summary}</div>
                ),
              )}
            </dd>
          </div>
        )}
        {report.vehicleIssue !== null && (
          <div data-kind="vehicleIssue">
            <dt>Train</dt>
            <dd>
              {report.vehicleRuns ? "Runs on the rails, but " : "Won't run on the rails: "}
              {report.vehicleIssue}.
            </dd>
          </div>
        )}
        {report.refusedConnectorRecords.length > 0 && (
          <div data-kind="refusedConnectorRecords">
            <dt>Connector records refused or unreadable</dt>
            <dd>
              {report.refusedConnectorRecords.map(({ partId, reason }) => (
                <div key={partId}>
                  <code>{partId}</code>: {reason}
                </div>
              ))}
            </dd>
          </div>
        )}
        {report.damagedLines.length > 0 && (
          <div data-kind="damagedLines">
            <dt>Damaged lines</dt>
            <dd>
              {linesText(report.damagedLines)}: part or shape lines that can&apos;t be read, so what
              they draw isn&apos;t in the model
            </dd>
          </div>
        )}
        {report.withoutConnectorRecords.length > 0 && (
          <div data-kind="withoutConnectorRecords">
            <dt>Without connector records</dt>
            <dd>
              Drawn with no connectors, because the import found no connector record for{" "}
              {report.withoutConnectorRecords.map((partId, index) => (
                <span key={partId}>
                  {index > 0 ? ", " : ""}
                  <code>{partId}</code>
                </span>
              ))}
              .
            </dd>
          </div>
        )}
      </dl>
      {custom.length > 0 && <CustomParts parts={custom} />}
      {report.track.length > 0 && <TrackParts parts={report.track} />}
      {(notDrawn.length > 0 || report.unknownColors.length > 0 || hasLooseGeometry) && (
        <>
          <h3>
            Not drawn: {instancesOfParts(notDrawnInstances, notDrawn.length)}
            {report.unknownColors.length > 0 ? ", plus unknown colours" : ""}
            {hasLooseGeometry ? ", plus loose geometry" : ""}
          </h3>
          <ul className="not-drawn">
            {notDrawn.map(({ part, reason }) => (
              <li key={part.reference} data-kind={part.kind}>
                <code>{part.reference}</code> ×{part.instances}: {reason}
              </li>
            ))}
            {report.looseGeometry.map((loose) => (
              <li key={`loose-${loose.section}`} data-kind="looseGeometry">
                <code>{loose.section}</code> ×{loose.occurrences}: {loose.triangles} triangles and{" "}
                {loose.quads} quads drawn directly in a model section, outside any part.
              </li>
            ))}
            {report.unknownColors.map((color) => (
              <li key={`color-${color.code}`} data-kind="unknownColor">
                Colour <code>{ldrawColorText(color.code)}</code> ×{color.instances}
                {unknownColorText(studio)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function ImportPipelineRows({ report }: { readonly report: ImportReport }) {
  const bundled = report.parts.filter((p) => p.kind === "bundle").length;
  const compiled = report.parts.filter((p) => p.kind === "compiled").length;
  return (
    <section className="stats-section" aria-label="Last import">
      <h3>Last import: {report.fileName}</h3>
      <dl>
        <div>
          <dt>Parts</dt>
          <dd>
            {bundled} from the bundle, {compiled} compiled from LDraw {commitOf(report)}
          </dd>
        </div>
        <div>
          <dt>Import</dt>
          <dd>
            {integer.format(report.timings.totalMs)} ms ({report.compileRounds} compile rounds,{" "}
            {report.bakeRounds} bake rounds, bake {integer.format(report.timings.bakeMs)} ms,{" "}
            {report.fetched.found} LDraw files, {integer.format(report.fetched.bytes / KIBIBYTE)}{" "}
            KiB fetched)
          </dd>
        </div>
      </dl>
    </section>
  );
}
