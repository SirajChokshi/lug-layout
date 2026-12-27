import { defineRule } from "@oxlint/plugins";

const PART_OR_SET_NUMBER = [
  /\bldraw:\d/,
  /\b\d{3,7}(?:[a-z]{1,3}\d{0,3})*\.dat\b/i,
  /^\d{4,7}-\d{1,2}$/,
  /^\d{4,6}(?:[a-z]\d{0,3}|[a-z]{2,3}\d{1,3})?$/i,
];

function namesPart(text: string): boolean {
  return PART_OR_SET_NUMBER.some((pattern) => pattern.test(text));
}

export const noPartNumbers = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow part and set numbers in placement, snap, connection, support and validation code.",
    },
    messages: {
      geometryOnly:
        "\"{{text}}\" names one part or set. Placement, snapping, connections, support and validation come from each part's own geometry, so a user's file joins like the real bricks (real-world-compatibility.mdc): read the fact from the part's data instead.",
    },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value === "string" && namesPart(node.value)) {
          context.report({ node, messageId: "geometryOnly", data: { text: node.value } });
        }
      },
      TemplateElement(node) {
        const text = node.value.cooked;
        if (text !== null && namesPart(text)) {
          context.report({ node, messageId: "geometryOnly", data: { text } });
        }
      },
    };
  },
});
