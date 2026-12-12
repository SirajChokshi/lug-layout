import { ldrawColorText, type RealElementsView } from "@brr/client";

type CheckedView = Extract<RealElementsView, { kind: "checked" }>;
type RealElements = CheckedView["result"];
type Mapped = RealElements["neverProduced"][number];
type Unverifiable = RealElements["unverifiable"][number];
type UnverifiableReason = Unverifiable["reason"];

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const UNVERIFIABLE_TEXT: Readonly<Record<UnverifiableReason, string>> = {
  custom: "a custom part, which no real element can match",
  "third-party": "a third-party part, not a LEGO element",
  part: "no Rebrickable part matches this LDraw part",
  color: "no single Rebrickable colour matches this LDraw colour",
  "part-and-color": "neither the part nor the colour matches Rebrickable",
  unlisted: "the element-existence table doesn't list its Rebrickable part",
};

function pairs(count: number): string {
  return `${integer.format(count)} part and colour ${count === 1 ? "pair" : "pairs"}`;
}

function colorText(code: number, names: CheckedView["colorNames"]): string {
  const name = names[code];
  return name === undefined
    ? `colour ${ldrawColorText(code)}`
    : `${name.replaceAll("_", " ")} (${code})`;
}

function assemblyText({ expandedFrom }: Mapped | Unverifiable): string {
  return expandedFrom === null ? "" : `, in assembly ${expandedFrom}`;
}

function producedText(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "was" : "were"} produced`;
}

function summaryText({ result }: CheckedView): string {
  const { level, checked, relative, neverProduced, unverifiable } = result;
  const variants =
    relative.length > 0
      ? `, ${integer.format(relative.length)} only as a printed or mould variant`
      : "";
  switch (level) {
    case "real":
      return `Real: all ${pairs(checked)} produced${variants}.`;
    case "unverifiable":
      return `Can't verify ${pairs(unverifiable.length)}; of the rest, ${producedText(checked)}${variants}.`;
    case "never-produced":
      return `Never produced: ${pairs(neverProduced.length)}${unverifiable.length > 0 ? `, and ${integer.format(unverifiable.length)} can't be verified` : ""}; of the rest, ${producedText(checked)}${variants}.`;
    default: {
      const unhandled: never = level;
      throw new Error(`unhandled real-elements level ${String(unhandled)}`);
    }
  }
}

function pairKey(kind: string, element: Mapped | Unverifiable): string {
  return `${kind}-${element.part}-${element.ldrawColor}-${element.expandedFrom ?? ""}`;
}

function PairText({
  element,
  names,
}: {
  readonly element: Mapped | Unverifiable;
  readonly names: CheckedView["colorNames"];
}) {
  return (
    <>
      <code>{element.part}</code> in {colorText(element.ldrawColor, names)} ×{element.quantity}
      {assemblyText(element)}
    </>
  );
}

export function RealElementsRow({ view }: { readonly view: RealElementsView | undefined }) {
  if (view === undefined) return null;
  if (view.kind === "unchecked") {
    return (
      <div data-kind="realElements" data-level="unchecked">
        <dt>Real elements</dt>
        <dd>Not checked: {view.reason}</dd>
      </div>
    );
  }
  const { level, relative, neverProduced, unverifiable } = view.result;
  return (
    <div data-kind="realElements" data-level={level}>
      <dt>Real elements</dt>
      <dd>
        {summaryText(view)}
        {neverProduced.map((element) => (
          <div
            key={pairKey("never", element)}
            data-kind="neverProduced"
            data-part={element.part}
            data-color={element.ldrawColor}
          >
            <PairText element={element} names={view.colorNames} />: never produced (Rebrickable{" "}
            {element.rebrickablePart} in colour {element.rebrickableColor})
          </div>
        ))}
        {relative.map((element) => (
          <div
            key={pairKey("relative", element)}
            data-kind="relative"
            data-part={element.part}
            data-color={element.ldrawColor}
          >
            <PairText element={element} names={view.colorNames} />: produced only as a printed or
            mould variant
          </div>
        ))}
        {unverifiable.map((element) => (
          <div
            key={pairKey("unverifiable", element)}
            data-kind="unverifiable"
            data-part={element.part}
            data-color={element.ldrawColor}
            data-reason={element.reason}
          >
            <PairText element={element} names={view.colorNames} />:{" "}
            {UNVERIFIABLE_TEXT[element.reason]}
          </div>
        ))}
      </dd>
    </div>
  );
}
