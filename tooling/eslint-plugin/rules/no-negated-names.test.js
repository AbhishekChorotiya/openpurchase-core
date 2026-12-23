import { ruleTester } from "../rule-tester.fixtures.js";
import { noNegatedNames } from "./no-negated-names.js";

const negated = [{ messageId: "negated" }];

ruleTester.run("no-negated-names", noNegatedNames, {
  valid: [
    { code: "const isNotice = true; const hasNode = false; const isNormal = true;" },
    { code: "const isEnabled = !isDisabled;" },
    // Someone else's name: imported, read, or a key of their object.
    { code: 'import { isNotNull } from "guards";\nexport const value = isNotNull(input);' },
    { code: "export const value = guards.isNotNull(input);" },
    { code: "export const options = { isNotified: true, hasNoFocus: false };" },
  ],
  invalid: [
    { code: "const isNotReady = true;", errors: negated },
    { code: "function hasNoItems(list) { return list.length === 0; }", errors: negated },
    { code: "export const check = (isNot: boolean) => isNot;", errors: negated },
    { code: "const { done: isNotDone } = state;", errors: negated },
    { code: "interface State { isNotReady: boolean }", errors: negated },
    { code: "interface State { hasNoItems(): boolean }", errors: negated },
    { code: "class State { hasNo2faToken = false; }", errors: negated },
    { code: "class State { get isNotReady() { return true; } }", errors: negated },
  ],
});
