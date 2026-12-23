// Support for each repo's config test: lints a snippet as if it were a file of a package, under that package's own config.
import assert from "node:assert/strict";
import { dirname, relative } from "node:path/posix";

import { ESLint } from "eslint";

// What each option of a restriction rule bans, one id per ban.
const BANS = {
  "no-restricted-globals": (options) =>
    (options[0].globals ?? options).map((option) => option.name),
  "no-restricted-properties": (options) =>
    options.map((option) => `${option.object}.${option.property}`),
  "no-restricted-syntax": (options) => options.map((option) => option.selector),
  "no-restricted-imports": (options) =>
    options.flatMap((option) =>
      option.patterns.map((pattern) => pattern.regex ?? pattern.group.join(" ")),
    ),
};

/** The id of every restriction a config array declares: `<rule> <what it bans>` or one of our own rule names. */
export function restrictionIds(config) {
  return config.flat().flatMap((block) =>
    Object.entries(block.rules ?? {}).flatMap(([rule, value]) => {
      const [severity, ...options] = [value].flat();
      if (severity === "off" || severity === 0) return [];
      if (rule.startsWith("openpurchase/")) return [rule];
      return rule in BANS ? BANS[rule](options).map((ban) => `${rule} ${ban}`) : [];
    }),
  );
}

export function createLinter(cwd) {
  const eslint = new ESLint({ cwd });

  // Only errors count: a warning fails no build. A file that was not linted would make `silent` pass without checking.
  async function errors(file, code) {
    const [result] = await eslint.lintText(code, { filePath: file });
    const skipped = result.messages.find(
      (message) => message.fatal || message.message.startsWith("File ignored"),
    );
    assert.equal(skipped, undefined, `${file} was not linted: ${skipped?.message}`);
    return result.messages.filter((message) => message.severity === 2);
  }

  async function reports(file, rule, code) {
    return (await errors(file, code)).some((message) => message.ruleId === rule);
  }

  async function fires(file, rule, code) {
    assert.ok(await reports(file, rule, code), `${rule} did not fire in ${file}: ${code}`);
  }

  return {
    fires,
    async silent(file, rule, code) {
      assert.ok(!(await reports(file, rule, code)), `${rule} fired in ${file}: ${code}`);
    },
    /** Every snippet of every case (`restriction id` to snippets) is reported in `file`. */
    async restricts(file, cases) {
      for (const [id, snippets] of Object.entries(cases)) {
        for (const code of snippets) await fires(file, id.split(" ")[0], code);
      }
    },
    /** The names in `targets` (name to module path in the package) that the boundaries rule stops `file` from importing. */
    async blockedImports(file, targets) {
      const names = Object.keys(targets);
      const code = names.map((name) => {
        const path = relative(dirname(file), targets[name]).replace(/\.ts(x?)$/, ".js$1");
        return `import "${path.startsWith(".") ? path : `./${path}`}";`;
      });
      const messages = await errors(file, code.join("\n"));
      return names.filter((name, index) =>
        messages.some(
          (message) => message.ruleId === "boundaries/dependencies" && message.line === index + 1,
        ),
      );
    },
  };
}
