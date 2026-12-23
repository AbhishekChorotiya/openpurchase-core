import { ruleTester } from "../rule-tester.fixtures.js";
import { noBareTodo } from "./no-bare-todo.js";

const marker = [{ messageId: "marker" }];

ruleTester.run("no-bare-todo", noBareTodo, {
  valid: [
    { code: "// TODO(#12): drop the retry" },
    { code: "/** Retries once. TODO(#12): drop it. */\nexport const a = 1;" },
    { code: "// todo lists and hacks in prose, IR_XXX, TODOS" },
    { code: 'export const text = "TODO";' },
  ],
  invalid: [
    { code: "// TODO: drop the retry", errors: marker },
    { code: "// TODO drop the retry", errors: marker },
    { code: "// TODO(#issue): drop the retry", errors: marker },
    { code: "// TODO(#12) drop the retry", errors: marker },
    { code: "// TODO(#12): one, TODO: two", errors: marker },
    { code: "/* FIXME: the retry */", errors: marker },
    { code: "// XXX", errors: marker },
    { code: "export const a = 1; // HACK(#12): the retry", errors: marker },
  ],
});
