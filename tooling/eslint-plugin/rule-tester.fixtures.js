// The RuleTester the rule tests share: TypeScript syntax, run by `node --test`.
import { describe, it } from "node:test";

import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";

RuleTester.describe = describe;
RuleTester.it = it;

export const ruleTester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
