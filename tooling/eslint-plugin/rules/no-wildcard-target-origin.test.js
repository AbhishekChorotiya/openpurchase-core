import { ruleTester } from "../rule-tester.fixtures.js";
import { noWildcardTargetOrigin } from "./no-wildcard-target-origin.js";

const wildcard = [{ messageId: "wildcard" }];

ruleTester.run("no-wildcard-target-origin", noWildcardTargetOrigin, {
  valid: [
    "frame.postMessage(message, origin);",
    'frame.postMessage(message, "https://shop.example");',
    "frame.postMessage(message, { targetOrigin: origin });",
    "port.postMessage(message); port.postMessage(message, [buffer]);",
    "frame.postMessage(...args);",
    'frame.postMessage("*", origin);',
    'other.send(message, "*");',
  ],
  invalid: [
    { code: 'frame.postMessage(message, "*");', errors: wildcard },
    { code: 'postMessage(message, "*");', errors: wildcard },
    { code: 'frame["postMessage"](message, "*");', errors: wildcard },
    { code: 'frame.postMessage(message, { targetOrigin: "*" });', errors: wildcard },
    { code: 'const ANY = "*"; frame.postMessage(message, ANY);', errors: wildcard },
    {
      code: 'const sendOptions = { targetOrigin: "*" }; frame.postMessage(message, sendOptions);',
      errors: wildcard,
    },
  ],
});
