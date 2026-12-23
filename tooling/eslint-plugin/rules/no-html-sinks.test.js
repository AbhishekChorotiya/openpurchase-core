import { ruleTester } from "../rule-tester.fixtures.js";
import { noHtmlSinks } from "./no-html-sinks.js";

const options = [{ allowedSinks: ["htmlProperty"] }];
const property = (name) => [{ messageId: "htmlProperty", data: { name } }];
const write = (name) => [{ messageId: "documentWrite", data: { name } }];
const timer = (name) => [{ messageId: "stringTimer", data: { name } }];
const only = (messageId) => [{ messageId }];
const parser = (name) => [{ messageId: "htmlParser", data: { name } }];

ruleTester.run("no-html-sinks", noHtmlSinks, {
  valid: [
    "node.textContent = text; const html = node.innerHTML;",
    "stream.write(chunk); document.querySelector(selector);",
    "setTimeout(() => work(), 10); setInterval(work, 10);",
    "const setTimeout = (text) => text; setTimeout('text');",
    "const Function = class {}; new Function();",
    '<div className="title">{text}</div>;',
    { code: "node.innerHTML = markup;", options },
    { code: "node.outerHTML = markup;", options },
    "const source = frame.srcdoc; node.setAttribute('src', url); node.getAttribute('srcdoc');",
    'parser.parseFromString(markup, "image/svg+xml"); parser.parseFromString(markup, type);',
    'Reflect.set(node, key, markup); Reflect.set(node, "textContent", markup);',
    "Object.assign(node, values, { textContent: markup, [key]: markup });",
    'const Reflect = { set: () => 1 }; Reflect.set(node, "innerHTML", markup);',
    "cache.set(node, 'innerHTML'); queue.assign(node, { innerHTML: markup });",
    // A missing argument is nothing to report.
    "parser.parseFromString(markup); node.setAttribute(); Reflect.set(node); Object.assign();",
    { code: 'Reflect.set(node, "innerHTML", markup);', options },
    { code: "Object.assign(node, { outerHTML: markup });", options },
  ].map((test) => (typeof test === "string" ? { code: test, filename: "view.tsx" } : test)),
  invalid: [
    { code: "node.innerHTML = markup;", errors: property("innerHTML") },
    { code: "node.outerHTML += markup;", errors: property("outerHTML") },
    { code: 'node["innerHTML"] = markup;', errors: property("innerHTML") },
    { code: 'node.insertAdjacentHTML("beforeend", markup);', errors: only("insertAdjacentHtml") },
    { code: "document.write(markup);", errors: write("write") },
    { code: "window.document.writeln(markup);", errors: write("writeln") },
    { code: "frame.contentDocument.write(markup);", errors: write("write") },
    { code: "eval(source);", errors: only("eval") },
    { code: "window.eval(source);", errors: only("eval") },
    { code: "Function(source);", errors: only("functionConstructor") },
    { code: "new Function(source);", errors: only("functionConstructor") },
    { code: "new globalThis.Function(source);", errors: only("functionConstructor") },
    { code: 'setTimeout("work()");', errors: timer("setTimeout") },
    { code: `window.setInterval(\`work(\${id})\`);`, errors: timer("setInterval") },
    { code: 'setTimeout("work(" + id);', errors: timer("setTimeout") },
    { code: 'const source = "work()"; setTimeout(source);', errors: timer("setTimeout") },
    {
      code: "<div dangerouslySetInnerHTML={{ __html: markup }} />;",
      filename: "view.tsx",
      errors: only("dangerouslySetInnerHtml"),
    },
    { code: "frame.srcdoc = markup;", errors: only("srcdoc") },
    { code: 'frame.setAttribute("srcdoc", markup);', errors: only("srcdoc") },
    { code: 'frame.setAttribute("srcDoc", markup);', errors: only("srcdoc") },
    { code: 'frame.setAttributeNS(null, "srcdoc", markup);', errors: only("srcdoc") },
    { code: "<iframe srcDoc={markup} />;", filename: "view.tsx", errors: only("srcdoc") },
    { code: "range.createContextualFragment(markup);", errors: parser("createContextualFragment") },
    { code: "node.setHTMLUnsafe(markup);", errors: parser("setHTMLUnsafe") },
    { code: "Document.parseHTMLUnsafe(markup);", errors: parser("parseHTMLUnsafe") },
    {
      code: 'new DOMParser().parseFromString(markup, "text/html");',
      errors: parser("parseFromString"),
    },
    {
      code: 'const type = "text/html"; parser.parseFromString(markup, type);',
      errors: parser("parseFromString"),
    },
    { code: 'Reflect.set(node, "innerHTML", markup);', errors: property("innerHTML") },
    { code: 'window.Reflect.set(frame, "srcdoc", markup);', errors: only("srcdoc") },
    { code: "Object.assign(node, { outerHTML: markup });", errors: property("outerHTML") },
    {
      code: 'const key = "innerHTML"; Object.assign(node, values, { [key]: markup });',
      errors: property("innerHTML"),
    },
    { code: "globalThis.Object.assign(frame, { srcdoc: markup });", errors: only("srcdoc") },
    { code: "frame.srcdoc = markup;", options, errors: only("srcdoc") },
    // Allowing one sink leaves every other sink banned.
    { code: "eval(source);", options, errors: only("eval") },
    {
      code: 'node.insertAdjacentHTML("beforeend", markup);',
      options,
      errors: only("insertAdjacentHtml"),
    },
  ],
});
