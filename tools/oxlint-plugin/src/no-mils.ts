import { defineRule } from "@oxlint/plugins";

const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu;
const MILS = "mils";

function namesMils(text: string): boolean {
  return (text.match(WORD) ?? []).some((word) => word.toLowerCase() === MILS);
}

export const noMils = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow naming MILS in placement, snap, connection, support and validation code.",
    },
    messages: {
      geometryOnly:
        "MILS is a module standard, not part geometry. Placement, snapping, connections, support and validation come from the parts' own studs, anti-studs, pins and holes (real-world-compatibility.mdc), so name the geometry instead.",
    },
    schema: [],
  },
  create(context) {
    return {
      Identifier(node) {
        if (namesMils(node.name)) context.report({ node, messageId: "geometryOnly" });
      },
      PrivateIdentifier(node) {
        if (namesMils(node.name)) context.report({ node, messageId: "geometryOnly" });
      },
      Literal(node) {
        const text = "regex" in node ? node.regex.pattern : node.value;
        if (typeof text === "string" && namesMils(text)) {
          context.report({ node, messageId: "geometryOnly" });
        }
      },
      TemplateElement(node) {
        if (namesMils(node.value.raw)) context.report({ node, messageId: "geometryOnly" });
      },
    };
  },
});
