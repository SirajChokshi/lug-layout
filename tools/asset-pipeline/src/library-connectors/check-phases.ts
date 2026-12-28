export const CHECK_PHASES = ["records", "end-faces", "moves", "seats", "pins"] as const;

export type CheckPhase = (typeof CHECK_PHASES)[number];

export const ONLY_FLAG = "--only";
const CHECK_FLAG = "--check";
const PHASE_SEPARATOR = ",";
const RECORDS_PHASE: CheckPhase = "records";
const PHASES_READING_RECORDS: ReadonlyArray<CheckPhase> = ["seats", "pins"];

const PHASE_BINARY: Readonly<Record<CheckPhase, string>> = {
  records: "library-connectors",
  "end-faces": "track-geometry",
  moves: "track-geometry",
  seats: "library-seats",
  pins: "library-pins",
};

export interface PhaseRun {
  readonly phases: ReadonlyArray<CheckPhase>;
  readonly binaries: ReadonlyArray<string>;
  readonly restoresInputsFirst: boolean;
  readonly ensuresPinnedRecordsFirst: boolean;
}

function isCheckPhase(name: string): name is CheckPhase {
  return CHECK_PHASES.some((phase) => phase === name);
}

function namedPhases(list: string | undefined): ReadonlyArray<CheckPhase> {
  if (list === undefined || list === "" || list.startsWith("--")) {
    throw new Error(`${ONLY_FLAG} names no phase; the phases are ${CHECK_PHASES.join(", ")}`);
  }
  const names = list.split(PHASE_SEPARATOR);
  const unknown = names.filter((name) => !isCheckPhase(name));
  if (unknown.length > 0) {
    throw new Error(
      `${ONLY_FLAG} names ${unknown.map((name) => `"${name}"`).join(", ")}, which is no phase; the phases are ${CHECK_PHASES.join(", ")}`,
    );
  }
  const repeated = names.filter((name, at) => names.indexOf(name) !== at);
  if (repeated.length > 0) {
    throw new Error(`${ONLY_FLAG} names ${[...new Set(repeated)].join(", ")} more than once`);
  }
  return CHECK_PHASES.filter((phase) => names.includes(phase));
}

export function selectedPhases(args: ReadonlyArray<string>): ReadonlyArray<CheckPhase> {
  const flags = args.flatMap((arg, at) => (arg === ONLY_FLAG ? [at] : []));
  const [flag] = flags;
  if (flag === undefined) return CHECK_PHASES;
  if (flags.length > 1) {
    throw new Error(
      `${ONLY_FLAG} is given more than once; list the phases after one, comma-separated`,
    );
  }
  if (!args.includes(CHECK_FLAG)) {
    throw new Error(`${ONLY_FLAG} runs part of the check, so it needs ${CHECK_FLAG}`);
  }
  return namedPhases(args[flag + 1]);
}

export function phaseRun(phases: ReadonlyArray<CheckPhase>): PhaseRun {
  const computesRecords = phases.includes(RECORDS_PHASE);
  return {
    phases: CHECK_PHASES.filter((phase) => phases.includes(phase)),
    binaries: [...new Set(phases.map((phase) => PHASE_BINARY[phase]))],
    restoresInputsFirst: !computesRecords,
    ensuresPinnedRecordsFirst:
      !computesRecords && phases.some((phase) => PHASES_READING_RECORDS.includes(phase)),
  };
}
