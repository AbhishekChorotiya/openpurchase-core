// Wire-to-domain reader for E1: the payment summary and its available payment methods.
import * as z from "zod/mini";

import type { SavedPaymentMethod } from "../../public/saved-payment-method.js";
import {
  type AvailablePaymentMethod,
  type ListedMethod,
  type PaymentExperience,
  type PaymentKind,
  type PaymentSummary,
} from "../../domain/payment.js";
import { typedKeys } from "../../lib/narrow.js";
import { PAYMENT_STATUSES } from "../../domain/payment-status.js";
import type {
  ClientPaymentMethodsListWire,
  PaymentMethodListIntentDataWire,
  ResponsePaymentMethodsEnabledForClientWire,
} from "../wire/client-payment-methods-list.js";
import { CARD_ROW, listedKind } from "../methods/registry.js";
import { readIntentPrefill, type SensitiveIntentPrefill } from "./intent-prefill.js";
import { readSavedMethods, type SavedMethods } from "./saved-methods.js";
import { readTimestamp } from "../timestamp.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../tolerant.js";

const methodSchema = z.object({
  payment_method: z.string(),
  payment_method_type: z.string(),
  card_networks: z.nullish(z.array(z.string())),
  bank_names: z.nullish(z.array(z.string())),
  payment_experience: z.nullish(z.array(z.string())),
  customer_acceptance_support: z.string(),
});

// Also exported into contract-manifest.json.
export const paymentMethodListSchema: z.ZodMiniType<ClientPaymentMethodsListWire> = z.object({
  payment_methods_enabled: z.array(methodSchema),
  customer_payment_methods: z.optional(z.array(z.unknown())),
  intent_data: z.object({
    payment_id: z.string(),
    status: z.string(),
    amount: z.number(),
    currency: z.nullish(z.string()),
    merchant_name: z.nullish(z.string()),
    return_url: z.nullish(z.string()),
    expires_on: z.nullish(z.string()),
    setup_future_usage: z.nullish(z.string()),
    payment_type: z.nullish(z.string()),
    mandate_payment: z.optional(z.unknown()),
    is_guest_customer: z.nullish(z.boolean()),
    // Prefill roots are read as unknown here and flattened by `readIntentPrefill`.
    billing: z.optional(z.unknown()),
    shipping: z.optional(z.unknown()),
    email: z.optional(z.unknown()),
    phone: z.optional(z.unknown()),
    name: z.optional(z.unknown()),
  }),
});

export interface PaymentMethodList {
  readonly payment: PaymentSummary;
  readonly paymentMethods: readonly ListedMethod[];
  readonly savedPaymentMethods: readonly SavedPaymentMethod[];
  // Engine-internal, never in the snapshot: what the confirm request needs but the public types hide.
  readonly savedFunding: SavedMethods["funding"];
  // Engine-internal: networks per E1 wire type (`credit`, `debit`, lowercase) before `mergeCardTypes` folds them, so the
  // form engine can pair each card type with the connectors eligible for the networks of that same type.
  readonly cardNetworksByType: Readonly<Record<string, readonly string[]>>;
  // SECURITY: customer PII from the intent; the holder redacts itself and is cleared by the session.
  readonly prefill: SensitiveIntentPrefill;
  // Whether the merchant's intent carries a non-empty root `email`. Read once from the raw intent so it survives the
  // prefill being cleared; the form never overwrites a merchant-set email.
  readonly hasEmail: boolean;
  readonly intent: {
    // The intent sets up a mandate: a `setup_mandate` or `new_mandate` payment, or a mandate payment.
    readonly hasMandate: boolean;
    readonly hasMandatePayment: boolean;
    readonly isGuest: boolean;
  };
}

// Returns undefined (and reports) when the response is unusable.
export function readPaymentMethodList(
  body: unknown,
  report: ContractReporter,
  // Epoch milliseconds (ClockPort.now()): saved cards expire at the end of their month.
  now: number,
): PaymentMethodList | undefined {
  const parsed = paymentMethodListSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, "paymentMethodList", parsed.error);
    return undefined;
  }
  const {
    intent_data: intent,
    payment_methods_enabled: methods,
    customer_payment_methods: savedItems,
  } = parsed.data;
  const expiresAt = intent.expires_on ? readTimestamp(intent.expires_on) : undefined;

  const payment = toPaymentSummary(intent, expiresAt, report);
  const available = methods.map((method) => toAvailableMethod(method, report));
  const saved = readSavedMethods(savedItems ?? [], report, now);
  return {
    payment,
    paymentMethods: mergeCardTypes(available),
    savedPaymentMethods: saved.methods,
    savedFunding: saved.funding,
    cardNetworksByType: cardNetworksByType(methods),
    prefill: readIntentPrefill(intent),
    hasEmail: typeof intent.email === "string" && intent.email.trim() !== "",
    intent: {
      hasMandate: hasMandate(intent),
      hasMandatePayment: hasMandatePayment(intent),
      isGuest: intent.is_guest_customer === true,
    },
  };
}

function cardNetworksByType(
  methods: readonly ResponsePaymentMethodsEnabledForClientWire[],
): Record<string, readonly string[]> {
  const byType = new Map<string, Set<string>>();
  for (const method of methods) {
    if (method.payment_method !== CARD_ROW.category) continue;
    const type = method.payment_method_type.toLowerCase();
    const networks = byType.get(type) ?? new Set<string>();
    for (const network of method.card_networks ?? []) networks.add(network);
    byType.set(type, networks);
  }
  return Object.fromEntries([...byType].map(([type, networks]) => [type, [...networks]]));
}

function toPaymentSummary(
  intent: PaymentMethodListIntentDataWire,
  expiresAt: ReturnType<typeof readTimestamp>,
  report: ContractReporter,
): PaymentSummary {
  return {
    id: intent.payment_id,
    status: readEnum(intent.status, PAYMENT_STATUSES, {
      location: "intent_data.status",
      fallback: "processing",
      report,
    }),
    amount: intent.amount,
    kind: paymentKind(intent),
    ...(intent.currency && { currency: intent.currency }),
    ...(intent.merchant_name && { merchantName: intent.merchant_name }),
    ...(intent.return_url && { returnUrl: intent.return_url }),
    ...(expiresAt && { expiresAt }),
  };
}

function hasMandatePayment(intent: PaymentMethodListIntentDataWire): boolean {
  return intent.mandate_payment !== undefined && intent.mandate_payment !== null;
}

function hasMandate(intent: PaymentMethodListIntentDataWire): boolean {
  return (
    intent.payment_type === "setup_mandate" ||
    intent.payment_type === "new_mandate" ||
    hasMandatePayment(intent)
  );
}

function paymentKind(intent: PaymentMethodListIntentDataWire): PaymentKind {
  if (intent.payment_type === "setup_mandate") return "setup";
  if (intent.payment_type === "recurring_mandate") return "recurring";
  const isSaving =
    intent.payment_type === "new_mandate" ||
    hasMandatePayment(intent) ||
    intent.setup_future_usage === "off_session";
  return isSaving ? "payment-and-save" : "payment";
}

const SAVE_SUPPORT = {
  supported: "yes",
  partially_supported: "some-connectors",
  unsupported: "no",
} as const satisfies Record<string, AvailablePaymentMethod["saveSupport"]>;
const SAVE_SUPPORT_VALUES = typedKeys(SAVE_SUPPORT);

// `link_wallet` and `collect_otp` have no SDK flow yet; they are left out on purpose.
const EXPERIENCES = {
  redirect_to_url: "redirect",
  invoke_sdk_client: "sdk",
  display_qr_code: "qr",
  one_click: "one-click",
  display_wait_screen: "wait-screen",
  invoke_payment_app: "payment-app",
  link_wallet: undefined,
  collect_otp: undefined,
} as const satisfies Record<string, PaymentExperience | undefined>;
const EXPERIENCE_VALUES = typedKeys(EXPERIENCES);

function toAvailableMethod(
  method: ResponsePaymentMethodsEnabledForClientWire,
  report: ContractReporter,
): ListedMethod {
  const kind = listedKind(method.payment_method, method.payment_method_type);
  const saveSupport = readEnum(method.customer_acceptance_support, SAVE_SUPPORT_VALUES, {
    location: "payment_methods_enabled.customer_acceptance_support",
    fallback: undefined,
    report,
  });
  const experience = (method.payment_experience ?? []).flatMap((value) => {
    const known = readEnum(value, EXPERIENCE_VALUES, {
      location: "payment_methods_enabled.payment_experience",
      fallback: undefined,
      report,
    });
    const mapped = known === undefined ? undefined : EXPERIENCES[known];
    return mapped === undefined ? [] : [mapped];
  });
  return {
    type: kind === "card" ? CARD_ROW.type : method.payment_method_type,
    category: method.payment_method,
    kind,
    saveSupport: saveSupport === undefined ? "no" : SAVE_SUPPORT[saveSupport],
    experience,
    ...(method.card_networks && { cardNetworks: method.card_networks }),
    ...(method.bank_names && { banks: method.bank_names }),
  };
}

// `credit` and `debit` become one `card` entry with the networks of both.
function mergeCardTypes(methods: readonly ListedMethod[]): ListedMethod[] {
  const cards = methods.filter((method) => method.kind === "card");
  const others = methods.filter((method) => method.kind !== "card");
  const [first] = cards;
  if (first === undefined) return others;
  const networks = new Set(cards.flatMap((card) => card.cardNetworks ?? []));
  const experience = new Set(cards.flatMap((card) => card.experience));
  return [
    {
      ...first,
      saveSupport: mergedSaveSupport(cards),
      experience: [...experience],
      cardNetworks: [...networks],
    },
    ...others,
  ];
}

function mergedSaveSupport(
  cards: readonly AvailablePaymentMethod[],
): AvailablePaymentMethod["saveSupport"] {
  if (cards.every((card) => card.saveSupport === "yes")) return "yes";
  return cards.some((card) => card.saveSupport !== "no") ? "some-connectors" : "no";
}
