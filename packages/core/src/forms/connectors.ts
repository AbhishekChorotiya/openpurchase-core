// Connector selection (doc 24 §4): one (payment method type, connector) pair per eligible connector, from the E2
// `payment_methods` eligibility rules filtered by the E1 card networks of the SAME wire type.
import { cardWireType } from "./dimensions.js";
import type { ConnectorPair } from "./types.js";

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

/** E1 card networks per wire type, read before credit and debit are merged. `undefined`: the type is not offered. */
export interface CardNetworksByType {
  readonly credit?: readonly string[] | undefined;
  readonly debit?: readonly string[] | undefined;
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
        for (const name of rule.eligible_connectors) {
          const connector = name.trim().toLowerCase();
          if (connector)
            pairs.set(`${wire}\u0000${connector}`, { paymentMethodType: wire, connector });
        }
      }
    }
  }
  return [...pairs.values()].sort(
    (a, b) =>
      a.paymentMethodType.localeCompare(b.paymentMethodType) ||
      a.connector.localeCompare(b.connector),
  );
}
