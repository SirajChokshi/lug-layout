import type { CrossingView } from "@brr/client";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const millimetres = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const MM_PER_LDU = 0.4;
const LDU_PER_STUD = 20;

function length(ldu: number): string {
  return `${millimetres.format(ldu * MM_PER_LDU)} mm`;
}

function studs(ldu: number): string {
  const count = ldu / LDU_PER_STUD;
  return `${integer.format(count)} ${count === 1 ? "stud" : "studs"}`;
}

export function crossingHeadline(crossing: CrossingView, index: number): string {
  const pieces = `${integer.format(crossing.tracks)} track ${crossing.tracks === 1 ? "piece" : "pieces"}`;
  return `Crossing ${index + 1}: ${pieces} over ${integer.format(crossing.roadwayCells)} studs of road`;
}

export function CrossingSummary({ crossing, index }: { crossing: CrossingView; index: number }) {
  const total = crossing.suggested + crossing.placed;
  return (
    <div className="crossing-summary">
      <p className="crossing-headline">{crossingHeadline(crossing, index)}</p>
      {total === 0 ? (
        <p>
          No ramp part fits here. A ramp has to reach the rail top, sit against the track and grip a
          road stud.
        </p>
      ) : (
        <>
          <ul aria-label="Crossing ramps">
            {crossing.ramps.map((ramp) => (
              <li key={ramp.part}>
                <strong>
                  {integer.format(ramp.count + ramp.placed)} × {ramp.part}
                </strong>{" "}
                {ramp.title}
                <span className="crossing-detail">
                  Rises {length(ramp.highEdgeLdu - ramp.lowEdgeLdu)} over {studs(ramp.runLdu)}
                  {ramp.placed > 0
                    ? `, ${integer.format(ramp.placed)} of ${integer.format(ramp.count + ramp.placed)} placed`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
          <p className="crossing-detail">
            {crossing.sides === 2
              ? "Ramps on both sides of the track"
              : `Ramps on ${integer.format(crossing.sides)} side${crossing.sides === 1 ? "" : "s"} of the track`}
            {crossing.railTopLdu === null
              ? ""
              : `, flush with the rail top ${length(crossing.railTopLdu)} above the road`}
            .
            {crossing.suggested > 0
              ? ` ${integer.format(crossing.suggested)} still to build, shown on the table, gripping ${integer.format(crossing.studMates)} road studs.`
              : " Every ramp is placed."}
          </p>
        </>
      )}
    </div>
  );
}
