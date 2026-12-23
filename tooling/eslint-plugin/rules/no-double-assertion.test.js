import { ruleTester } from "../rule-tester.fixtures.js";
import { noDoubleAssertion } from "./no-double-assertion.js";

const through = (type) => [{ messageId: "double", data: { type } }];

ruleTester.run("no-double-assertion", noDoubleAssertion, {
  valid: [
    "const x = value as string;",
    "const x = value as unknown;",
    "const x = (value as Shape) as const;",
    "const x = (value satisfies Shape) as Shape;",
  ],
  invalid: [
    { code: "const x = value as unknown as Shape;", errors: through("unknown") },
    { code: "const x = value as any as Shape;", errors: through("any") },
    { code: "const x = value as never as Shape;", errors: through("never") },
    { code: "const x = value as object as Shape;", errors: through("object") },
    { code: "const x = value as {} as Shape;", errors: through("{}") },
    { code: "const x = (value satisfies unknown) as Shape;", errors: through("unknown") },
    { code: "const x = <Shape>(<unknown>value);", errors: through("unknown") },
  ],
});
