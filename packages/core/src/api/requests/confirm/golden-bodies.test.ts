// Golden request bodies of the card paths, recorded from the builder before the generalisation (M2 step 4, U1):
// every card, saved card and form-patch case must keep producing the same bytes.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../../forms/sealed.js";
import type { FieldKind, FormWrite } from "../../../forms/types.js";
import { markSensitive } from "../../../lib/brand.js";
import { buildConfirmRequest } from "./build-confirm-request.js";
import { APPLE_PAY_ROW, GOOGLE_PAY_ROW, PAYPAL_ROW } from "../../methods/registry.js";
import type {
  ConfirmIntentInput,
  ConfirmMethodInput,
  ConfirmRequestInput,
} from "./confirm-request-input.js";

// 2026-12-15T00:00:00Z
const NOW = 1_797_292_800_000;

const BROWSER_INFO = {
  userAgent: "fake-agent",
  language: "en",
  colorDepth: 5,
  screenHeight: 900,
  screenWidth: 1440,
  timeZone: -60,
};

const CARD = {
  number: "4242424242424242", // gitleaks:allow
  expiryMonth: "12",
  expiryYear: "2030",
  cvc: "123",
};

const NEW_CARD: ConfirmMethodInput = {
  kind: "newCard",
  card: markSensitive({ ...CARD, holderName: "Jane Doe" }),
};
const NEW_CARD_NO_NAME: ConfirmMethodInput = { kind: "newCard", card: markSensitive(CARD) };
const SAVED_CARD: ConfirmMethodInput = {
  kind: "savedCard",
  paymentToken: "tok_1",
  paymentMethodType: "credit",
  cvc: markSensitive("456"),
};
const SAVED_NO_CVC: ConfirmMethodInput = { ...SAVED_CARD, cvc: undefined };
const SAVED_NO_TYPE: ConfirmMethodInput = { ...SAVED_CARD, paymentMethodType: undefined };

const GOOGLE_PAY: ConfirmMethodInput = {
  kind: "wallet",
  row: GOOGLE_PAY_ROW,
  connector: "stripe",
  payment: markSensitive({
    wallet: "google_pay",
    data: {
      type: "CARD",
      description: "Visa •••• 1111",
      info: { cardNetwork: "VISA", cardDetails: "1111" },
      tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok_wallet" },
    },
  }),
};

const APPLE_PAY: ConfirmMethodInput = {
  kind: "wallet",
  row: APPLE_PAY_ROW,
  connector: "stripe",
  payment: markSensitive({
    wallet: "apple_pay",
    data: {
      paymentData: '{"version":"EC_v1"}',
      paymentMethod: { displayName: "Visa 1111", network: "Visa", type: "debit" },
      transactionIdentifier: "txn_1",
    },
  }),
};

// The order id is PayPal's (an opaque string); the body names the connector the order was created for.
const PAYPAL: ConfirmMethodInput = {
  kind: "wallet",
  row: PAYPAL_ROW,
  connector: "paypal",
  payment: markSensitive({ wallet: "paypal", data: { orderId: "ORDER_1" } }),
};

const PLAIN: ConfirmIntentInput = {
  hasMandate: false,
  hasMandatePayment: false,
  isGuest: false,
};
const CONSENTED = { isChecked: true, saveSupport: "yes" } as const;
const NOT_CONSENTED = { isChecked: false, saveSupport: "yes" } as const;

const formWrite = (
  path: FormWrite["path"],
  value: string,
  kind: FieldKind = "text",
): FormWrite => ({
  path,
  kind,
  value: new SealedValue(value),
});

const BILLING: FormWrite[] = [
  formWrite(["payment_method_data", "billing", "address", "first_name"], " Jane "),
  formWrite(["payment_method_data", "billing", "address", "last_name"], "Doe"),
  formWrite(["payment_method_data", "billing", "address", "line1"], "1 Main St"),
  formWrite(["payment_method_data", "billing", "address", "line2"], "  "),
  formWrite(["payment_method_data", "billing", "address", "country"], "us", "country"),
  formWrite(["payment_method_data", "billing", "email"], "jane@example.test"),
];

// What `collect` writes for a Google Pay sheet: the email, the billing address and the shipping address, with names.
const COLLECTED: FormWrite[] = [
  formWrite(["email"], "jane@example.test"),
  formWrite(["payment_method_data", "billing", "address", "first_name"], "Jane"),
  formWrite(["payment_method_data", "billing", "address", "last_name"], "Doe"),
  formWrite(["payment_method_data", "billing", "address", "line1"], "1 Main St"),
  formWrite(["payment_method_data", "billing", "address", "country"], "us", "country"),
  formWrite(["shipping", "address", "first_name"], "Jo"),
  formWrite(["shipping", "address", "last_name"], "Ship"),
  formWrite(["shipping", "address", "line1"], "2 Ship Rd"),
  formWrite(["shipping", "address", "country"], "de", "country"),
];

const OUTSIDE_BILLING: FormWrite[] = [
  formWrite(["shipping", "address", "city"], "Berlin"),
  formWrite(["shipping", "phone", "number"], "123456"),
  formWrite(["shipping", "email"], "s@example.test"),
  formWrite(["email"], "root@example.test"),
  formWrite(["customer", "document_details", "document_type"], "cpf"),
  formWrite(["customer", "document_details", "document_number"], "123"),
];

const REJECTED: FormWrite["path"][] = [
  ["payment_method_data", "card", "card_number"],
  ["payment_method_data", "billing", "address", "__proto__"],
  ["shipping", "__proto__", "x"],
  ["constructor", "prototype"],
  ["client_secret"],
  ["return_url"],
  ["amount"],
  ["confirm"],
  ["customer_acceptance", "acceptance_type"],
  ["browser_info", "language"],
  ["payment_method_data"],
];

const ARRAYS: FormWrite[] = [
  formWrite(["order_details", 0, "product_name"], "Shirt"),
  formWrite(["order_details", 0, "quantity"], "2"),
  formWrite(["order_details", 1, "product_name"], "Hat"),
  formWrite(["metadata", "note"], "n"),
  formWrite(["order_details", "x"], "bad"),
  formWrite(["metadata", 0], "bad"),
];

type Case = [name: string, input: Partial<ConfirmRequestInput>];

const CASES: Case[] = [
  ["new card", {}],
  ["new card without holder name", { method: NEW_CARD_NO_NAME }],
  ["new card without return url", { returnUrl: undefined }],
  ["new card with billing", { form: BILLING }],
  ["new card with billing and root email", { form: [...BILLING, ...OUTSIDE_BILLING] }],
  [
    "new card with an intent email",
    { intent: { ...PLAIN, hasEmail: true }, form: OUTSIDE_BILLING },
  ],
  ["saved card with cvc", { method: SAVED_CARD }],
  ["saved card without cvc", { method: SAVED_NO_CVC }],
  ["saved card without type", { method: SAVED_NO_TYPE }],
  ["saved card with cvc and billing", { method: SAVED_CARD, form: BILLING }],
  ["saved card without cvc and with billing", { method: SAVED_NO_CVC, form: BILLING }],
  ["form paths outside billing", { form: OUTSIDE_BILLING }],
  ["rejected form paths", { form: REJECTED.map((path) => formWrite(path, "x")) }],
  ["array and clashing form paths", { form: ARRAYS }],
  ["empty form", { form: [] }],
  ["consent, normal payment", { saveConsent: CONSENTED }],
  ["consent, method cannot be saved", { saveConsent: { isChecked: true, saveSupport: "no" } }],
  [
    "consent, some connectors",
    { saveConsent: { isChecked: true, saveSupport: "some-connectors" } },
  ],
  ["consent, guest", { intent: { ...PLAIN, isGuest: true }, saveConsent: CONSENTED }],
  ["saved card, consent", { method: SAVED_CARD, saveConsent: CONSENTED }],
  ["setup mandate", { intent: { ...PLAIN, hasMandate: true } }],
  ["new mandate", { intent: { ...PLAIN, hasMandate: true } }],
  ["mandate payment", { intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true } }],
  ["saved card, setup mandate", { method: SAVED_CARD, intent: { ...PLAIN, hasMandate: true } }],
  [
    "saved card, mandate payment",
    { method: SAVED_CARD, intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true } },
  ],
  ["google pay", { method: GOOGLE_PAY }],
  ["google pay with billing", { method: GOOGLE_PAY, form: BILLING }],
  ["apple pay", { method: APPLE_PAY }],
  ["paypal", { method: PAYPAL }],
  ["apple pay with collected contacts", { method: APPLE_PAY, form: COLLECTED }],
  ["google pay with collected contacts", { method: GOOGLE_PAY, form: COLLECTED }],
  [
    "google pay with collected contacts and an intent email",
    { method: GOOGLE_PAY, form: COLLECTED, intent: { ...PLAIN, hasEmail: true } },
  ],
  ["guest, setup mandate", { intent: { ...PLAIN, hasMandate: true, isGuest: true } }],
  ["recurring mandate", { intent: { ...PLAIN, hasMandate: false } }],
  [
    "saved card, recurring mandate, consent",
    {
      method: SAVED_CARD,
      intent: { ...PLAIN, hasMandate: false },
      saveConsent: CONSENTED,
    },
  ],
];

// Prettier keeps an array of short strings on one line, so the recorded files (which `format:check` covers) do too.
const toGoldenText = (body: unknown): string =>
  `${JSON.stringify(body, null, 2).replace(/\[\s+("[^"\n]*"(?:,\s+"[^"\n]*")*)\s+\]/g, (...[, items]: string[]) => `[${(items ?? "").replace(/,\s+/g, ", ")}]`)}\n`;

describe("golden request bodies of the card and wallet paths", () => {
  it.each(CASES)("%s", async (name, over) => {
    const body = buildConfirmRequest(
      {
        method: NEW_CARD,
        returnUrl: "https://merchant.test/return",
        browserInfo: BROWSER_INFO,
        intent: PLAIN,
        saveConsent: NOT_CONSENTED,
        ...over,
      },
      { locale: "de", now: NOW },
    );
    await expect(toGoldenText(body)).toMatchFileSnapshot(
      `__golden__/${name.replace(/[^a-z0-9]+/gi, "-")}.json`,
    );
  });
});
