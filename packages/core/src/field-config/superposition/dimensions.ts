// Evaluation-context dimensions of a method form (doc 24 §5): the card (Card, Credit, Debit) and the registry methods.
import type { PaymentKind } from "../../domain/payment.js";
import { revealSensitive, type Sensitive } from "../../lib/brand.js";
import type { CacContext } from "./cac/evaluate.js";
import type { ConditionScalar, ConnectorPair, ConnectorRules } from "./provider-inputs.js";

/** Backend casing of the card payment method dimension. */
const CARD_METHOD = "Card";

const CARD_TYPES = { credit: "Credit", debit: "Debit" } as const;

/** Maps an SDK or wire card type (`credit`, `Debit`, ...) to the backend dimension value. */
export function cardWireType(type: string): "Credit" | "Debit" | undefined {
  const key = type.trim().toLowerCase();
  return key === "credit" || key === "debit" ? CARD_TYPES[key] : undefined;
}

/** Mirrors the backend's `is_cit_transaction` for the kinds the SDK knows (doc 24 §5). */
export function mandateType(kind: PaymentKind): "mandate" | "non_mandate" {
  return kind === "setup" || kind === "payment-and-save" ? "mandate" : "non_mandate";
}

/**
 * Normalises a typed or prefilled country: trim, uppercase, and keep it only when it is a member of the config's
 * `country` dimension enum. SECURITY: the input is sensitive; the result is a public enum member, so it is safe as
 * an evaluation dimension, and nothing else is returned.
 */
export function normalizeCountry(
  country: Sensitive<string> | undefined,
  allowed: readonly string[] | undefined,
): string | undefined {
  if (country === undefined || allowed === undefined) return undefined;
  const value = revealSensitive(country).trim().toUpperCase();
  return allowed.includes(value) ? value : undefined;
}

export interface EvaluationContextInput {
  readonly rules: ConnectorRules;
  readonly pair: ConnectorPair;
  /** Already normalised with `normalizeCountry`. */
  readonly country?: string | undefined;
  readonly mandate: "mandate" | "non_mandate";
  /** The config's `payment_method` value of a registry method (its row's); the card when absent. */
  readonly paymentMethod?: string | undefined;
}

/** Builds the context for one (type, connector) pair. Dimensions without a value are omitted, never empty. */
export function buildEvaluationContext(input: EvaluationContextInput): CacContext {
  const { rules, pair, country, mandate, paymentMethod = CARD_METHOD } = input;
  const context: Record<string, ConditionScalar> = {
    payment_method: paymentMethod,
    connector: pair.connector.toLowerCase(),
    mandate_type: mandate,
    always_collect_billing_details_from_wallet_connector:
      rules.profile.shouldAlwaysCollectBillingFromWallet,
    always_collect_shipping_details_from_wallet_connector:
      rules.profile.shouldAlwaysCollectShippingFromWallet,
  };
  if (pair.paymentMethodType !== undefined) context["payment_method_type"] = pair.paymentMethodType;
  if (country) context["country"] = country;
  const currency = rules.currency?.trim().toUpperCase();
  if (currency) context["currency"] = currency;
  // SECURITY: merchant identifiers stay inside the evaluation context; never logged or put in diagnostics.
  for (const field of [
    "profile_id",
    "processor_merchant_id",
    "organization_id",
    "provider_merchant_id",
  ] as const) {
    const id = rules.ids[field];
    if (id) context[field] = id;
  }
  return context;
}
