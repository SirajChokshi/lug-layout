import type { Rule } from "@oxlint/plugins";
import { bindingOf } from "./name-scopes.ts";
import { RuleTester } from "./rule-tester.test-support.ts";

const unboundWrite: Rule = {
  create: (context) => ({
    "AssignmentExpression > MemberExpression > Identifier.object"(node) {
      if (node.type === "Identifier" && bindingOf(context.sourceCode, node) === null) {
        context.report({ node, message: "global" });
      }
    },
  }),
};
const global = [{ message: "global" }];

new RuleTester().run("bindingOf", unboundWrite, {
  valid: ["class Error {}\nError.x = 1;", "function f(Error) { Error.x = 1; }"],
  invalid: [
    { code: "interface Error {}\nError.x = 1;", filename: "a.ts", errors: global },
    { code: "type Error = string;\nError.x = 1;", filename: "a.ts", errors: global },
    { code: "function f<Error>() { Error.x = 1; }", filename: "a.ts", errors: global },
  ],
});
