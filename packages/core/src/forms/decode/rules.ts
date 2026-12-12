import type { RuleRef } from "../types.js";

const MAX_PATTERN_LENGTH = 512;

/**
 * Static check for nested quantifiers such as `(a+)+`, `(a*)+`, `(a+)*` or `(a+){2,}`: the shapes behind
 * catastrophic backtracking. Conservative: some safe patterns are refused, which only costs a weaker check.
 */
function hasNestedQuantifier(pattern: string): boolean {
  // One entry per open group: did a quantifier occur inside it?
  const groups: boolean[] = [];
  let isInClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (ch === "\\") {
      i++;
      continue;
    }
    if (isInClass) {
      if (ch === "]") isInClass = false;
      continue;
    }
    if (ch === "[") isInClass = true;
    else if (ch === "(") groups.push(false);
    else if (ch === "+" || ch === "*" || (ch === "{" && /^\{\d+,\d*\}/.test(pattern.slice(i)))) {
      if (groups.length > 0) groups[groups.length - 1] = true;
    } else if (ch === ")") {
      const hasInner = groups.pop() ?? false;
      const next = pattern.charAt(i + 1);
      const isQuantified =
        next === "+" || next === "*" || (next === "{" && /^\{\d+,\d*\}/.test(pattern.slice(i + 1)));
      if (hasInner && isQuantified) return true;
      // A quantifier anywhere inside a nested group is inside its parent too.
      if ((hasInner || isQuantified) && groups.length > 0) groups[groups.length - 1] = true;
    }
  }
  return false;
}

/** True when the pattern is short, free of nested quantifiers and compiles with the `u` flag. */
function isSafeRegex(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) return false;
  if (hasNestedQuantifier(pattern)) return false;
  try {
    new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
}

export interface DecodedRules {
  readonly rules: readonly RuleRef[];
  /** A `regex` rule was refused by the guard (`required` and `max_length` stay). */
  readonly hasDroppedRegex: boolean;
  /** The rule id is not known to step 1 (`required` and `max_length` stay). */
  readonly hasUnknownRule: boolean;
}

/**
 * Builds the rule list of one field. Order matters: `required` first, so an empty value reports "required" and not
 * "invalid". `ruleType` is the backend `_validation_rule_type`.
 */
export function decodeRules(
  ruleType: string | undefined,
  pattern: string | undefined,
  maxLength: number,
): DecodedRules {
  const rules: RuleRef[] = [{ rule: "required" }, { rule: "max_length", value: maxLength }];
  let hasDroppedRegex = false;
  let hasUnknownRule = false;
  switch (ruleType ?? "") {
    case "":
    case "no_validation":
      break;
    case "regex":
      if (pattern !== undefined && isSafeRegex(pattern)) rules.push({ rule: "regex", pattern });
      else hasDroppedRegex = true;
      break;
    case "email":
      rules.push({ rule: "email" });
      break;
    case "first_name":
    case "last_name":
      rules.push({ rule: "name" });
      break;
    case "phone":
      rules.push({ rule: "phone" });
      break;
    default:
      hasUnknownRule = true;
  }
  return { rules, hasDroppedRegex, hasUnknownRule };
}
