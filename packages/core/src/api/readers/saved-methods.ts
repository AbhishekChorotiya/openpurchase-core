// Wire-to-domain reader for E1 `customer_payment_methods`: masked saved cards, read item by item.
import * as z from "zod/mini";

import { brandFromNetworkName } from "../../domain/card/brands.js";
import { isExpiryPast } from "../../domain/card/card-expiry.js";
import type { CardBrand } from "../../domain/card/card-brand.js";
import { CARD_FUNDING, type CardFunding } from "../../domain/card/card-funding.js";
import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import type { CustomerPaymentMethodForClientWire } from "../wire/client-payment-methods-list.js";
import { CARD_ROW } from "../methods/registry.js";
import { readTimestamp } from "../timestamp.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../tolerant.js";

// Doc 07 §5.1; the snapshot schema of the web SDK repeats these caps.
export const MAX_SAVED_METHODS = 200;
const MAX_NAME_LENGTH = 128;
const LAST4_PATTERN = /^\d{4}$/;
const EXPIRY_MONTH_PATTERN = /^\d{1,2}$/;
const EXPIRY_YEAR_PATTERN = /^(\d{2}|\d{4})$/;
const TWO_DIGIT_YEAR_BASE = 2000;

const itemSchema: z.ZodMiniType<CustomerPaymentMethodForClientWire> = z.object({
  payment_token: z.string(),
  payment_method: z.string(),
  payment_method_type: z.nullish(z.string()),
  default_payment_method_set: z.boolean(),
  requires_cvv: z.boolean(),
  last_used_at: z.nullish(z.string()),
  payment_method_data: z.nullish(
    z.object({
      card: z.optional(
        z.object({
          scheme: z.nullish(z.string()),
          last4_digits: z.nullish(z.string()),
          expiry_month: z.nullish(z.string()),
          expiry_year: z.nullish(z.string()),
          card_holder_name: z.nullish(z.string()),
          nick_name: z.nullish(z.string()),
          card_network: z.nullish(z.string()),
        }),
      ),
    }),
  ),
});

export interface SavedMethods {
  readonly methods: readonly SavedPaymentMethod[];
  // The card's funding (`payment_method_type`) per method id; the public type merges credit and debit into `card`.
  readonly funding: ReadonlyMap<string, CardFunding>;
}

// SECURITY: reports carry paths and constants only, never a token, last4, name or network value.
export function readSavedMethods(
  items: readonly unknown[],
  report: ContractReporter,
  now: number,
): SavedMethods {
  const methods: SavedPaymentMethod[] = [];
  const funding = new Map<string, CardFunding>();
  for (const item of items) {
    if (methods.length === MAX_SAVED_METHODS) break;
    const parsed = itemSchema.safeParse(item);
    if (!parsed.success) {
      reportSchemaMismatch(
        report,
        "paymentMethodList",
        parsed.error,
        "customer_payment_methods[].",
      );
      continue;
    }
    const method = toSavedMethod(parsed.data, report, now);
    if (method === undefined) continue;
    methods.push(method);
    const wireType = parsed.data.payment_method_type;
    const known = wireType
      ? readEnum(wireType, CARD_FUNDING, {
          location: "customer_payment_methods.payment_method_type",
          fallback: undefined,
          report,
        })
      : undefined;
    if (known !== undefined) funding.set(method.id, known);
  }
  return { methods, funding };
}

function toSavedMethod(
  item: CustomerPaymentMethodForClientWire,
  report: ContractReporter,
  now: number,
): SavedPaymentMethod | undefined {
  const card = item.payment_method_data?.card;
  if (item.payment_method !== CARD_ROW.category || card === undefined) {
    // Wallets and bank debits are not saved methods of this SDK yet.
    report({
      kind: "unknown_value",
      location: "customer_payment_methods.payment_method",
      value: "unsupported",
    });
    return undefined;
  }
  const expiry = readExpiry(card.expiry_month, card.expiry_year);
  if (!card.last4_digits || !LAST4_PATTERN.test(card.last4_digits) || expiry === undefined) {
    report({
      kind: "schema_mismatch",
      endpoint: "paymentMethodList",
      path: "customer_payment_methods[].payment_method_data.card",
    });
    return undefined;
  }
  const brand = readBrand(card.card_network, card.scheme);
  if (brand === undefined) {
    report({
      kind: "unknown_value",
      location: "customer_payment_methods.card_network",
      value: "unmapped",
    });
  }
  const holderName = truncateName(card.card_holder_name);
  const nickname = truncateName(card.nick_name);
  const lastUsedAt = item.last_used_at ? readTimestamp(item.last_used_at) : undefined;
  return {
    id: item.payment_token,
    type: CARD_ROW.type,
    card: {
      ...(brand && { brand }),
      last4: card.last4_digits,
      expiryMonth: expiry.month,
      expiryYear: expiry.year,
      isExpired: isExpiryPast(expiry.month, expiry.year, now),
      ...(holderName && { holderName }),
      ...(nickname && { nickname }),
    },
    isDefault: item.default_payment_method_set,
    ...(lastUsedAt && { lastUsedAt }),
    requiresCvc: item.requires_cvv,
  };
}

const truncateName = (name: string | null | undefined): string | undefined =>
  name?.trim().slice(0, MAX_NAME_LENGTH);

function readBrand(
  network: string | null | undefined,
  scheme: string | null | undefined,
): CardBrand | undefined {
  const fromNetwork = network ? brandFromNetworkName(network) : undefined;
  return fromNetwork ?? (scheme ? brandFromNetworkName(scheme) : undefined);
}

function readExpiry(
  month: string | null | undefined,
  year: string | null | undefined,
): { month: number; year: number } | undefined {
  if (!month || !year || !EXPIRY_MONTH_PATTERN.test(month) || !EXPIRY_YEAR_PATTERN.test(year))
    return undefined;
  const monthNumber = Number(month);
  if (monthNumber < 1 || monthNumber > 12) return undefined;
  return {
    month: monthNumber,
    year: year.length === 2 ? TWO_DIGIT_YEAR_BASE + Number(year) : Number(year),
  };
}
