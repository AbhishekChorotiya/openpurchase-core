import { isSafeRegex } from "../../../forms/regex-guard.js";
import type { RuleRef } from "../../../forms/form-contracts.js";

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
    case "date_of_birth":
      rules.push({ rule: "date_of_birth" });
      break;
    default:
      hasUnknownRule = true;
  }
  return { rules, hasDroppedRegex, hasUnknownRule };
}
