// Tests for the confirm request builder: body variants, the key allowlist and the customer_acceptance rules.
import { describe, expect, it } from "vitest";

import { markSensitive } from "../../../lib/index.js";
import { buildConfirmRequest, CONFIRM_CONTRIBUTORS } from "./build-confirm-request.js";
import type { ConfirmContributor } from "./contributors/contributor.js";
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

const NEW_CARD: ConfirmMethodInput = {
  kind: "newCard",
  card: markSensitive({
    number: "4242424242424242", // gitleaks:allow
    expiryMonth: "12",
    expiryYear: "2030",
    cvc: "123",
    holderName: "Jane Doe",
  }),
};

const SAVED_CARD: ConfirmMethodInput = {
  kind: "savedCard",
  paymentToken: "tok_1",
  paymentMethodType: "credit",
  cvc: markSensitive("456"),
};

const PLAIN: ConfirmIntentInput = {
  paymentType: "normal",
  hasMandatePayment: false,
  isGuest: false,
};

// Doc 10 E4 allowlist, limited to what the builder can produce today.
const ALLOWED_KEYS = [
  "payment_method",
  "payment_method_type",
  "payment_method_data",
  "payment_token",
  "return_url",
  "browser_info",
  "customer_acceptance",
  "mandate_data",
];

function build(over: Partial<ConfirmRequestInput> = {}) {
  return buildConfirmRequest(
    {
      method: NEW_CARD,
      returnUrl: "https://merchant.test/return",
      browserInfo: BROWSER_INFO,
      intent: PLAIN,
      saveConsent: { isChecked: false, saveSupport: "yes" },
      ...over,
    },
    { locale: "de", now: NOW },
  );
}

describe("buildConfirmRequest", () => {
  it("builds a new card body without payment_method_type", () => {
    const body = build();
    expect(body).toEqual({
      payment_method: "card",
      payment_method_data: {
        card: {
          card_number: "4242424242424242", // gitleaks:allow
          card_exp_month: "12",
          card_exp_year: "2030",
          card_cvc: "123",
          card_holder_name: "Jane Doe",
        },
      },
      return_url: "https://merchant.test/return",
      browser_info: {
        user_agent: "fake-agent",
        accept_header: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        language: "en",
        color_depth: 24,
        screen_height: 900,
        screen_width: 1440,
        time_zone: -60,
        java_enabled: false,
        java_script_enabled: true,
        accept_language: "de",
      },
    });
  });

  it("leaves out card_holder_name when the name element is not mounted", () => {
    const body = build({
      method: {
        kind: "newCard",
        card: markSensitive({
          number: "4242424242424242", // gitleaks:allow
          expiryMonth: "12",
          expiryYear: "2030",
          cvc: "123",
        }),
      },
    });
    expect(body.payment_method_data).not.toHaveProperty("card.card_holder_name");
  });

  it("builds a saved card body with the token, the wire type and card_token.card_cvc only", () => {
    const body = build({ method: SAVED_CARD });
    expect(body).toMatchObject({
      payment_method: "card",
      payment_method_type: "credit",
      payment_token: "tok_1",
      payment_method_data: { card_token: { card_cvc: "456" } },
    });
    expect(body.payment_method_data).not.toHaveProperty("card");
  });

  it("sends no payment_method_data for a saved card that needs no security code", () => {
    const body = build({ method: { ...SAVED_CARD, cvc: undefined } as ConfirmMethodInput });
    expect(body).not.toHaveProperty("payment_method_data");
    expect(body).toHaveProperty("payment_token", "tok_1");
  });

  it("omits payment_method_type when the backend gave none", () => {
    const body = build({
      method: { ...SAVED_CARD, paymentMethodType: undefined } as ConfirmMethodInput,
    });
    expect(body).not.toHaveProperty("payment_method_type");
  });

  it("omits return_url when there is none", () => {
    expect(build({ returnUrl: undefined })).not.toHaveProperty("return_url");
  });

  it("throws when two contributors write the same top-level key", () => {
    const duplicate = { name: "dup", build: () => ({ return_url: "https://other.test" }) };
    const original = [...CONFIRM_CONTRIBUTORS];
    (CONFIRM_CONTRIBUTORS as ConfirmContributor[]).push(duplicate);
    try {
      expect(() => build()).toThrow(/"dup" writes duplicate key "return_url"/);
    } finally {
      (CONFIRM_CONTRIBUTORS as ConfirmContributor[]).splice(0, Infinity, ...original);
    }
  });
});

type Case = [
  name: string,
  method: ConfirmMethodInput,
  intent: ConfirmIntentInput,
  consent: ConfirmRequestInput["saveConsent"],
  hasAcceptance: boolean,
  hasMandateData: boolean,
];

const CONSENTED = { isChecked: true, saveSupport: "yes" } as const;
const NOT_CONSENTED = { isChecked: false, saveSupport: "yes" } as const;

const CASES: Case[] = [
  ["new card, normal payment, no consent", NEW_CARD, PLAIN, NOT_CONSENTED, false, false],
  ["new card, normal payment, consent", NEW_CARD, PLAIN, CONSENTED, true, false],
  [
    "new card, consent but the method cannot be saved",
    NEW_CARD,
    PLAIN,
    { isChecked: true, saveSupport: "no" },
    false,
    false,
  ],
  ["new card, consent, guest", NEW_CARD, { ...PLAIN, isGuest: true }, CONSENTED, false, false],
  ["saved card, normal payment, consent", SAVED_CARD, PLAIN, CONSENTED, false, false],
  [
    "new card, setup mandate",
    NEW_CARD,
    { ...PLAIN, paymentType: "setup_mandate" },
    NOT_CONSENTED,
    true,
    false,
  ],
  [
    "new card, new mandate",
    NEW_CARD,
    { ...PLAIN, paymentType: "new_mandate" },
    NOT_CONSENTED,
    true,
    false,
  ],
  [
    "new card, mandate terms on the payment",
    NEW_CARD,
    { ...PLAIN, hasMandatePayment: true },
    NOT_CONSENTED,
    true,
    true,
  ],
  [
    "saved card, setup mandate",
    SAVED_CARD,
    { ...PLAIN, paymentType: "setup_mandate" },
    NOT_CONSENTED,
    true,
    false,
  ],
  [
    "saved card, mandate terms on the payment",
    SAVED_CARD,
    { ...PLAIN, hasMandatePayment: true },
    NOT_CONSENTED,
    true,
    true,
  ],
  [
    "guest, setup mandate",
    NEW_CARD,
    { ...PLAIN, paymentType: "setup_mandate", isGuest: true },
    NOT_CONSENTED,
    true,
    false,
  ],
  [
    "new card, recurring mandate, no consent",
    NEW_CARD,
    { ...PLAIN, paymentType: "recurring_mandate" },
    NOT_CONSENTED,
    false,
    false,
  ],
  [
    "saved card, recurring mandate, consent",
    SAVED_CARD,
    { ...PLAIN, paymentType: "recurring_mandate" },
    CONSENTED,
    false,
    false,
  ],
];

describe("customer_acceptance and mandate_data", () => {
  it.each(CASES)("%s", (name, method, intent, consent, hasAcceptance, hasMandateData) => {
    const body = build({ method, intent, saveConsent: consent });

    // Only the allowlisted top-level keys, whatever the variant.
    expect(Object.keys(body).filter((key) => !ALLOWED_KEYS.includes(key))).toEqual([]);
    if (hasAcceptance) {
      expect(body.customer_acceptance).toEqual({
        acceptance_type: "online",
        accepted_at: "2026-12-15T00:00:00.000Z",
        online: { user_agent: "fake-agent" },
      });
    } else {
      expect(body).not.toHaveProperty("customer_acceptance");
    }
    if (hasMandateData) {
      expect(body.mandate_data).toEqual({ customer_acceptance: body.customer_acceptance });
    } else {
      expect(body).not.toHaveProperty("mandate_data");
    }
  });

  it("never sends an ip_address, anywhere in the body", () => {
    const body = build({ intent: { ...PLAIN, hasMandatePayment: true } });
    expect(JSON.stringify(body)).not.toContain("ip_address");
  });
});

describe("the key allowlist", () => {
  it("holds for every method and intent combination", () => {
    for (const method of [NEW_CARD, SAVED_CARD]) {
      for (const [, , intent] of CASES) {
        const keys = Object.keys(build({ method, intent, saveConsent: CONSENTED }));
        expect(keys.filter((key) => !ALLOWED_KEYS.includes(key))).toEqual([]);
      }
    }
  });

  it("never sends server-owned fields", () => {
    const keys = Object.keys(build({ intent: { ...PLAIN, hasMandatePayment: true } }));
    for (const forbidden of [
      "amount",
      "currency",
      "customer_id",
      "setup_future_usage",
      "payment_type",
      "client_secret",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });
});

// Doc 10 E4 field table: each field is owned by one contributor, by the API client, or deferred.
type Owner = string;
const FIELD_TABLE: readonly (readonly [field: string, owner: Owner])[] = [
  ["client_secret", "api-client"],
  ["payment_method", "base"],
  ["payment_method_type", "savedCard"],
  ["payment_method_data", "newCard"],
  ["payment_token", "savedCard"],
  ["payment_method_data.card_token.card_cvc", "savedCard"],
  ["payment_experience", "deferred:M2"],
  ["billing", "deferred:M2"],
  ["shipping", "deferred:M2"],
  ["email", "deferred:M2"],
  ["customer.document_details", "deferred:M2"],
  ["description", "deferred:M2"],
  ["return_url", "base"],
  ["browser_info", "base"],
  ["customer_acceptance", "customerAcceptance"],
  ["mandate_data", "mandateConsent"],
  ["threeds_method_comp_ind", "deferred:M3"],
  ["retry_action", "deferred:M3"],
];

describe("FIELD_TABLE (doc 10 E4)", () => {
  const contributorNames = CONFIRM_CONTRIBUTORS.map((contributor) => contributor.name);

  it("names only real contributors, the api-client or a deferred milestone", () => {
    for (const [field, owner] of FIELD_TABLE) {
      const isValid =
        owner === "api-client" || owner.startsWith("deferred:") || contributorNames.includes(owner);
      expect(isValid, `${field} -> ${owner}`).toBe(true);
    }
  });

  it("gives every contributor at least one field", () => {
    const owners = new Set(FIELD_TABLE.map(([, owner]) => owner));
    for (const name of contributorNames) {
      expect(owners.has(name), name).toBe(true);
    }
  });

  it("keeps the builder's output keys inside the table, owned by the contributor that wrote them", () => {
    for (const method of [NEW_CARD, SAVED_CARD]) {
      const input: ConfirmRequestInput = {
        method,
        returnUrl: "https://merchant.test/return",
        browserInfo: BROWSER_INFO,
        intent: { ...PLAIN, hasMandatePayment: true },
        saveConsent: CONSENTED,
      };
      for (const contributor of CONFIRM_CONTRIBUTORS) {
        const fragment = contributor.build({ input, locale: "de", now: NOW }) ?? {};
        for (const key of Object.keys(fragment)) {
          const row = FIELD_TABLE.find(([field]) => field === key);
          expect(row, `${key} missing from FIELD_TABLE`).toBeDefined();
          // payment_method_data is shared by the card contributors' rows, so only the table membership is checked for it.
          if (key !== "payment_method_data" && key !== "payment_method_type") {
            expect(row?.[1], key).toBe(contributor.name);
          }
        }
      }
    }
  });
});
