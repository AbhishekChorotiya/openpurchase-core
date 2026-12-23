import { ruleTester } from "../rule-tester.fixtures.js";
import { navigationOnlyInLoader } from "./navigation-only-in-loader.js";

const options = [{ allowedFiles: ["src/loader/navigation/**"] }];
const navigation = [{ messageId: "navigation" }];
const popup = [{ messageId: "popup" }];

ruleTester.run("navigation-only-in-loader", navigationOnlyInLoader, {
  valid: [
    "const url = location.href; location.reload();",
    'user.location.assign("home"); text.replace("a", "b");',
    "dialog.open();",
    "const open = () => {}; open();",
    'const location = {}; location.href = "home";',
    { code: "location.assign(url);", filename: "src/loader/navigation/navigate.ts", options },
    { code: "window.open(url);", filename: "src/loader/navigation/navigate.ts", options },
  ],
  invalid: [
    { code: "location.assign(url);", errors: navigation },
    { code: "location.replace(url);", errors: navigation },
    { code: "window.location.assign(url);", errors: navigation },
    { code: "top.location.replace(url);", errors: navigation },
    { code: "frame.contentWindow.location.assign(url);", errors: navigation },
    { code: "location = url;", errors: navigation },
    { code: "window.location = url;", errors: navigation },
    { code: "location.href = url;", errors: navigation },
    { code: "window.parent.location.href = url;", errors: navigation },
    { code: "open(url);", errors: popup },
    { code: "window.open(url);", errors: popup },
    { code: "globalThis.open(url);", errors: popup },
    {
      code: "location.assign(url);",
      filename: "src/loader/api/go.ts",
      options,
      errors: navigation,
    },
    { code: "window.open(url);", filename: "src/overlay/popup.ts", options, errors: popup },
  ],
});
