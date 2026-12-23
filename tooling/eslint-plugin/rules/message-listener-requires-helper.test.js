import { ruleTester } from "../rule-tester.fixtures.js";
import { messageListenerRequiresHelper } from "./message-listener-requires-helper.js";

const options = [{ allowedFiles: ["src/shared/protocol/**"] }];
const listener = [{ messageId: "listener" }];

ruleTester.run("message-listener-requires-helper", messageListenerRequiresHelper, {
  valid: [
    'port.addEventListener("message", handle);',
    "port.onmessage = handle;",
    'window.addEventListener("load", handle);',
    'const self = {}; self.addEventListener("message", handle);',
    'const addEventListener = () => {}; addEventListener("message");',
    {
      code: 'window.addEventListener("message", handle);',
      filename: "src/shared/protocol/link.ts",
      options,
    },
  ],
  invalid: [
    { code: 'window.addEventListener("message", handle);', errors: listener },
    { code: 'self.addEventListener("message", handle);', errors: listener },
    { code: 'globalThis.addEventListener("message", handle);', errors: listener },
    { code: 'addEventListener("message", handle);', errors: listener },
    { code: 'window["addEventListener"]("message", handle);', errors: listener },
    { code: 'const TYPE = "message"; window.addEventListener(TYPE, handle);', errors: listener },
    { code: "window.onmessage = handle;", errors: listener },
    { code: "self.onmessage = handle;", errors: listener },
    { code: "onmessage = handle;", errors: listener },
    {
      code: 'window.addEventListener("message", handle);',
      filename: "src/shared/other.ts",
      options,
      errors: listener,
    },
  ],
});
