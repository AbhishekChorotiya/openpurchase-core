// Connector selection (doc 24 §4): one (payment method type, connector) pair per eligible connector, from the E2
// `payment_methods` eligibility rules filtered by the E1 card networks of the SAME wire type.
import type { CardNetworksByType, FieldConfigRequest } from "../../forms/form-contracts.js";
import { cardWireType } from "./dimensions.js";
import type { ConnectorPair } from "./provider-inputs.js";

/** Structural view of one E2 `payment_methods[].payment_method_types[]` entry. */
interface EligibilityType {
  readonly payment_method_type: string;
  readonly payment_method_criteria?: string | null | undefined;
  readonly criteria_rules: readonly {
    readonly criteria_value: string;
    readonly eligible_connectors: readonly string[];
  }[];
}

export interface EligibilityEntry {
  readonly payment_method: string;
  readonly payment_method_types: readonly EligibilityType[];
}

/**
 * Pairs for the card method. A `card_network` criteria rule counts only when its value is one of the E1 networks of
 * that type; any other criteria (or none) unions every rule, because the choice arrives with a later step. Connector
 * names are trimmed and lowercased; duplicates (the recorded config lists `adyen` twice) collapse. The result is
 * sorted by type then connector so evaluation and tests are deterministic.
 */
export function selectCardPairs(
  eligibility: readonly EligibilityEntry[],
  networks: CardNetworksByType,
): readonly ConnectorPair[] {
  const pairs = new Map<string, ConnectorPair>();
  for (const entry of eligibility) {
    if (entry.payment_method !== "card") continue;
    for (const type of entry.payment_method_types) {
      const wire = cardWireType(type.payment_method_type);
      if (wire === undefined) continue;
      const offered = networks[wire === "Credit" ? "credit" : "debit"];
      if (offered === undefined) continue;
      const allowed = new Set(offered.map((network) => network.toLowerCase()));
      const isByNetwork = type.payment_method_criteria === "card_network";
      for (const rule of type.criteria_rules) {
        if (isByNetwork && !allowed.has(rule.criteria_value.toLowerCase())) continue;
        for (const connector of connectorsOf(rule)) {
          pairs.set(`${wire}\u0000${connector}`, { paymentMethodType: wire, connector });
        }
      }
    }
  }
  return sortPairs(pairs);
}

/**
 * Pairs for a registry method: its own `(payment_method, payment_method_type)` entry, every pair carrying the row's
 * dimension value. A rule counts when its criteria is the method's experience (or `default`), or a bank the payment
 * lists (or `default`; every rule when E1 lists none); any other criteria, or none, unions every rule, as for a card.
 * A method the config has no entry for has no pair: its form is empty.
 */
export function selectMethodPairs(
  eligibility: readonly EligibilityEntry[],
  request: Pick<
    FieldConfigRequest,
    "category" | "paymentMethod" | "experience" | "banks" | "dimensions"
  >,
): readonly ConnectorPair[] {
  const paymentMethodType = request.dimensions?.paymentMethodType;
  const pairs = new Map<string, ConnectorPair>();
  for (const entry of eligibility) {
    if (entry.payment_method !== request.category) continue;
    for (const type of entry.payment_method_types) {
      if (type.payment_method_type !== request.paymentMethod) continue;
      for (const rule of type.criteria_rules) {
        if (!isRuleChosen(type.payment_method_criteria, rule.criteria_value, request)) continue;
        for (const connector of connectorsOf(rule)) {
          pairs.set(connector, { paymentMethodType, connector });
        }
      }
    }
  }
  return sortPairs(pairs);
}

/** A rule's connector names as the pairs carry them: trimmed and lowercased, blank ones left out. */
function connectorsOf(rule: EligibilityType["criteria_rules"][number]): readonly string[] {
  return rule.eligible_connectors
    .map((name) => name.trim().toLowerCase())
    .filter((connector) => connector !== "");
}

function isRuleChosen(
  criteria: string | null | undefined,
  value: string,
  request: Pick<FieldConfigRequest, "experience" | "banks">,
): boolean {
  if (criteria === "payment_experience") return value === "default" || value === request.experience;
  if (criteria === "bank_name") {
    return value === "default" || request.banks.length === 0 || request.banks.includes(value);
  }
  return true;
}

function sortPairs(pairs: ReadonlyMap<string, ConnectorPair>): readonly ConnectorPair[] {
  return [...pairs.values()].sort(
    (a, b) =>
      compareUnits(a.paymentMethodType ?? "", b.paymentMethodType ?? "") ||
      compareUnits(a.connector, b.connector),
  );
}

/** UTF-16 code-unit order: locale independent, so pair order never varies by device. */
function compareUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
