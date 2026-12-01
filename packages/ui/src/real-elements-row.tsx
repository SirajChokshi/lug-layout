import type { RealElementsView } from "@brr/client";

type CheckedView = Extract<RealElementsView, { kind: "checked" }>;
type RealElements = CheckedView["result"];
type Mapped = RealElements["neverProduced"][number];
type Unverifiable = RealElements["unverifiable"][number];
type UnverifiableReason = Unverifiable["reason"];

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const UNVERIFIABLE_TEXT: Readonly<Record<UnverifiableReason, string>> = {
  custom: "a custom part, so no real element can match it",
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
  return name === undefined ? `colour ${code}` : `${name.replaceAll("_", " ")} (${code})`;
}

function assemblyText({ expandedFrom }: Mapped | Unverifiable): string {
  return expandedFrom === null ? "" : `, in assembly ${expandedFrom}`;
}

function summaryText({ result }: CheckedView): string {
  const { level, checked, neverProduced, unverifiable } = result;
  const relative =
    result.relative.length > 0
      ? ` (${integer.format(result.relative.length)} only as a printed or mould variant)`
      : "";
  switch (level) {
    case "real":
      return `Real: all ${pairs(checked)} were produced${relative}.`;
    case "unverifiable":
      return `Can't verify ${pairs(unverifiable.length)}; the other ${pairs(checked)} were produced${relative}.`;
    case "never-produced":
      return `Never produced: ${pairs(neverProduced.length)}${unverifiable.length > 0 ? `, ${integer.format(unverifiable.length)} more can't be verified` : ""}; ${pairs(checked)} were produced${relative}.`;
    default: {
      const unhandled: never = level;
      throw new Error(`unhandled real-elements level ${String(unhandled)}`);
    }
  }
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
        {(relative.length > 0 || neverProduced.length > 0 || unverifiable.length > 0) && (
          <ul className="real-elements">
            {neverProduced.map((element) => (
              <li
                key={`never-${element.part}-${element.ldrawColor}-${element.expandedFrom ?? ""}`}
                data-kind="neverProduced"
                data-part={element.part}
                data-color={element.ldrawColor}
              >
                <code>{element.part}</code> in {colorText(element.ldrawColor, view.colorNames)} ×
                {element.quantity}
                {assemblyText(element)}: Rebrickable lists no {element.rebrickablePart} in colour{" "}
                {element.rebrickableColor} in any set or element.
              </li>
            ))}
            {relative.map((element) => (
              <li
                key={`relative-${element.part}-${element.ldrawColor}-${element.expandedFrom ?? ""}`}
                data-kind="relative"
                data-part={element.part}
                data-color={element.ldrawColor}
              >
                <code>{element.part}</code> in {colorText(element.ldrawColor, view.colorNames)} ×
                {element.quantity}
                {assemblyText(element)}: produced only as a printed or mould variant of Rebrickable{" "}
                {element.rebrickablePart}, so it counts as real.
              </li>
            ))}
            {unverifiable.map((element) => (
              <li
                key={`unverifiable-${element.part}-${element.ldrawColor}-${element.expandedFrom ?? ""}`}
                data-kind="unverifiable"
                data-part={element.part}
                data-color={element.ldrawColor}
                data-reason={element.reason}
              >
                <code>{element.part}</code> in {colorText(element.ldrawColor, view.colorNames)} ×
                {element.quantity}
                {assemblyText(element)}: {UNVERIFIABLE_TEXT[element.reason]}.
              </li>
            ))}
          </ul>
        )}
      </dd>
    </div>
  );
}
