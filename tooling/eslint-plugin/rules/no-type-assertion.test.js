import { ruleTester } from "../rule-tester.fixtures.js";
import { noTypeAssertion } from "./no-type-assertion.js";

const assertion = [{ messageId: "assertion" }];

ruleTester.run("no-type-assertion", noTypeAssertion, {
  valid: [
    'const x = "a" as const;',
    'const x = <const>"a";',
    "const x = value satisfies Shape;",
    "const x: Shape = value!;",
  ],
  invalid: [
    { code: "const x = value as Shape;", errors: assertion },
    { code: "const x = value as unknown;", errors: assertion },
    { code: "const x = <Shape>value;", errors: assertion },
    { code: "const x = value as typeof other;", errors: assertion },
  ],
});
