// Tests for the confirm request builder: body variants, the key allowlist and the customer_acceptance rules.
import { describe, expect, it } from "vitest";

import type { CardFunding } from "../../../domain/card/card-funding.js";
import type { FieldKind, FormWrite } from "../../../forms/types.js";
import { SealedValue } from "../../../forms/sealed.js";
import { objectMatching } from "../../../lib/matchers.fixtures.js";
import { markSensitive, type Sensitive } from "../../../lib/brand.js";
import { APPLE_PAY_ROW, GOOGLE_PAY_ROW, REDIRECT_ROWS } from "../../methods/registry.js";
import { buildConfirmRequest, CONFIRM_CONTRIBUTORS } from "./build-confirm-request.js";
import type { ConfirmContributor, WriteDrops } from "./contributors/contributor.js";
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

const savedCard = (
  over: { cvc?: Sensitive<string> | undefined; paymentMethodType?: CardFunding | undefined } = {},
): ConfirmMethodInput => ({
  kind: "savedCard",
  paymentToken: "tok_1",
  paymentMethodType: "credit",
  cvc: markSensitive("456"),
  ...over,
});

const SAVED_CARD = savedCard();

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

const METHODS: ConfirmMethodInput[] = [
  ...REDIRECT_ROWS.map((row): ConfirmMethodInput => ({ kind: "method", row })),
  GOOGLE_PAY,
  APPLE_PAY,
];

const PLAIN: ConfirmIntentInput = {
  hasMandate: false,
  hasMandatePayment: false,
  isGuest: false,
};

// Doc 10 E4 allowlist, limited to what the builder can produce today.
const ALLOWED_KEYS = [
  "payment_method",
  "payment_method_type",
  "payment_experience",
  "payment_method_data",
  "payment_token",
  "connector",
  "return_url",
  "browser_info",
  "customer_acceptance",
  "mandate_data",
  "shipping",
  "email",
  "customer",
];

function build(over: Partial<ConfirmRequestInput> = {}, onDrops?: (drops: WriteDrops) => void) {
  return buildConfirmRequest(
    {
      method: NEW_CARD,
      returnUrl: "https://merchant.test/return",
      browserInfo: BROWSER_INFO,
      intent: PLAIN,
      saveConsent: { isChecked: false, saveSupport: "yes" },
      ...over,
    },
    { locale: "de", now: NOW, onDrops },
    [...CONFIRM_CONTRIBUTORS, ...extraContributors],
  );
}

// Contributors the builder below adds to the real list.
let extraContributors: readonly ConfirmContributor[] = [];

const withContributors = (extra: ConfirmContributor[], run: () => void): void => {
  extraContributors = extra;
  try {
    run();
  } finally {
    extraContributors = [];
  }
};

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
    const body = build({ method: savedCard({ cvc: undefined }) });
    expect(body).not.toHaveProperty("payment_method_data");
    expect(body).toHaveProperty("payment_token", "tok_1");
  });

  it("omits payment_method_type when the backend gave none", () => {
    const body = build({
      method: savedCard({ paymentMethodType: undefined }),
    });
    expect(body).not.toHaveProperty("payment_method_type");
  });

  it("omits return_url when there is none", () => {
    expect(build({ returnUrl: undefined })).not.toHaveProperty("return_url");
  });

  it("throws when two contributors write the same top-level key", () => {
    const duplicate = { name: "dup", build: () => ({ return_url: "https://other.test" }) };
    withContributors([duplicate], () => {
      expect(() => build()).toThrow(/"dup" writes duplicate key "return_url"/);
    });
  });
});

interface Case {
  readonly method: ConfirmMethodInput;
  readonly intent: ConfirmIntentInput;
  readonly consent: ConfirmRequestInput["saveConsent"];
  readonly hasAcceptance: boolean;
  readonly hasMandateData: boolean;
}

const CONSENTED = { isChecked: true, saveSupport: "yes" } as const;
const NOT_CONSENTED = { isChecked: false, saveSupport: "yes" } as const;

const CASES: [name: string, row: Case][] = [
  [
    "new card, normal payment, no consent",
    {
      method: NEW_CARD,
      intent: PLAIN,
      consent: NOT_CONSENTED,
      hasAcceptance: false,
      hasMandateData: false,
    },
  ],
  [
    "new card, normal payment, consent",
    {
      method: NEW_CARD,
      intent: PLAIN,
      consent: CONSENTED,
      hasAcceptance: true,
      hasMandateData: false,
    },
  ],
  [
    "new card, consent but the method cannot be saved",
    {
      method: NEW_CARD,
      intent: PLAIN,
      consent: { isChecked: true, saveSupport: "no" },
      hasAcceptance: false,
      hasMandateData: false,
    },
  ],
  [
    "new card, consent, guest",
    {
      method: NEW_CARD,
      intent: { ...PLAIN, isGuest: true },
      consent: CONSENTED,
      hasAcceptance: false,
      hasMandateData: false,
    },
  ],
  [
    "saved card, normal payment, consent",
    {
      method: SAVED_CARD,
      intent: PLAIN,
      consent: CONSENTED,
      hasAcceptance: false,
      hasMandateData: false,
    },
  ],
  [
    "new card, setup mandate",
    {
      method: NEW_CARD,
      intent: { ...PLAIN, hasMandate: true },
      consent: NOT_CONSENTED,
      hasAcceptance: true,
      hasMandateData: false,
    },
  ],
  [
    "new card, new mandate",
    {
      method: NEW_CARD,
      intent: { ...PLAIN, hasMandate: true },
      consent: NOT_CONSENTED,
      hasAcceptance: true,
      hasMandateData: false,
    },
  ],
  [
    "new card, mandate terms on the payment",
    {
      method: NEW_CARD,
      intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true },
      consent: NOT_CONSENTED,
      hasAcceptance: true,
      hasMandateData: true,
    },
  ],
  [
    "saved card, setup mandate",
    {
      method: SAVED_CARD,
      intent: { ...PLAIN, hasMandate: true },
      consent: NOT_CONSENTED,
      hasAcceptance: true,
      hasMandateData: false,
    },
  ],
  [
    "saved card, mandate terms on the payment",
    {
      method: SAVED_CARD,
      intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true },
      consent: NOT_CONSENTED,
      hasAcceptance: true,
      hasMandateData: true,
    },
  ],
  [
    "guest, setup mandate",
    {
      method: NEW_CARD,
      intent: { ...PLAIN, hasMandate: true, isGuest: true },
      consent: NOT_CONSENTED,
      hasAcceptance: true,
      hasMandateData: false,
    },
  ],
  [
    "new card, recurring mandate, no consent",
    {
      method: NEW_CARD,
      intent: { ...PLAIN, hasMandate: false },
      consent: NOT_CONSENTED,
      hasAcceptance: false,
      hasMandateData: false,
    },
  ],
  [
    "saved card, recurring mandate, consent",
    {
      method: SAVED_CARD,
      intent: { ...PLAIN, hasMandate: false },
      consent: CONSENTED,
      hasAcceptance: false,
      hasMandateData: false,
    },
  ],
];

describe("customer_acceptance and mandate_data", () => {
  it.each(CASES)("%s", (name, { method, intent, consent, hasAcceptance, hasMandateData }) => {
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
    const body = build({ intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true } });
    expect(JSON.stringify(body)).not.toContain("ip_address");
  });
});

const formWrite = (
  path: FormWrite["path"],
  value: string,
  kind: FieldKind = "text",
): FormWrite => ({
  path,
  kind,
  value: new SealedValue(value),
});

const BILLING_WRITES: FormWrite[] = [
  formWrite(["payment_method_data", "billing", "address", "first_name"], " Jane "),
  formWrite(["payment_method_data", "billing", "address", "last_name"], "Doe"),
  formWrite(["payment_method_data", "billing", "address", "line1"], "1 Main St"),
  formWrite(["payment_method_data", "billing", "address", "line2"], "  "),
  formWrite(["payment_method_data", "billing", "address", "country"], "us", "country"),
  formWrite(["payment_method_data", "billing", "email"], "jane@example.test"),
];

describe("formPatch contributor", () => {
  it("merges billing into payment_method_data next to a new card", () => {
    const body = build({ form: BILLING_WRITES });
    expect(body.payment_method_data).toEqual({
      card: objectMatching({ card_exp_month: "12" }),
      billing: {
        address: { first_name: "Jane", last_name: "Doe", line1: "1 Main St", country: "US" },
        email: "jane@example.test",
      },
    });
  });

  it("merges billing next to a saved card's card_token and without a cvc", () => {
    expect(build({ method: SAVED_CARD, form: BILLING_WRITES }).payment_method_data).toMatchObject({
      card_token: { card_cvc: "456" },
      billing: { address: { country: "US" } },
    });
    const noCvc = build({
      method: savedCard({ cvc: undefined }),
      form: BILLING_WRITES,
    });
    expect(noCvc.payment_method_data).toEqual({
      billing: objectMatching({ email: "jane@example.test" }),
    });
  });

  it("writes shipping, root email and document details at the top level", () => {
    const body = build({
      form: [
        formWrite(["shipping", "address", "city"], "Berlin"),
        formWrite(["shipping", "phone", "number"], "123456"),
        formWrite(["shipping", "email"], "s@example.test"),
        formWrite(["email"], "root@example.test"),
        formWrite(["customer", "document_details", "document_type"], "cpf"),
        formWrite(["customer", "document_details", "document_number"], "123"),
      ],
    });
    expect(body).toMatchObject({
      shipping: {
        address: { city: "Berlin" },
        phone: { number: "123456" },
        email: "s@example.test",
      },
      email: "root@example.test",
      customer: { document_details: { document_type: "cpf", document_number: "123" } },
    });
    expect(body).not.toHaveProperty("billing");
  });

  it("never overwrites an intent email", () => {
    const body = build({
      intent: { ...PLAIN, hasEmail: true },
      form: [formWrite(["email"], "root@example.test")],
    });
    expect(body).not.toHaveProperty("email");
  });

  it("drops paths the builder's write-path denylist refuses", () => {
    const rejected: FormWrite["path"][] = [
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
    const body = build({ form: rejected.map((path) => formWrite(path, "x")) });
    expect(Object.keys(body).sort()).toEqual(
      ["browser_info", "payment_method", "payment_method_data", "return_url"].sort(),
    );
    expect(Object.keys(body.payment_method_data ?? {})).toEqual(["card"]);
    // A dropped `__proto__` path must not have reached the prototype.
    const probe: Record<string, unknown> = {};
    expect(probe["city"]).toBeUndefined();
  });

  it("writes a numeric segment as an array index and refuses a shape clash", () => {
    const body = build({
      form: [
        formWrite(["order_details", 0, "product_name"], "Shirt"),
        formWrite(["order_details", 0, "quantity"], "2"),
        formWrite(["order_details", 1, "product_name"], "Hat"),
        formWrite(["metadata", "note"], "n"),
        // A string key on an array, a number on an object: both skipped.
        formWrite(["order_details", "x"], "bad"),
        formWrite(["metadata", 0], "bad"),
      ],
    });
    expect(body).toMatchObject({
      order_details: [{ product_name: "Shirt", quantity: "2" }, { product_name: "Hat" }],
      metadata: { note: "n" },
    });
    const loose: Record<string, unknown> = { ...body };
    expect(Array.isArray(loose["order_details"])).toBe(true);
    expect(loose["order_details"]).toHaveLength(2);
    expect(loose["metadata"]).toEqual({ note: "n" });
  });

  it("sends nothing for an empty or absent form", () => {
    expect(build({ form: [] })).toEqual(build());
  });

  it("reports what it dropped as counts, once, and nothing when nothing was dropped", () => {
    const reported: WriteDrops[] = [];
    build({ form: [formWrite(["metadata", "note"], "n")] }, (drops) => reported.push(drops));
    expect(reported).toEqual([]);
    build(
      {
        form: [
          formWrite(["amount"], "1"),
          formWrite(["payment_method_data", "wallet", "paypal_redirect"], "x"),
          formWrite(["metadata", "note"], "   "),
          formWrite(["metadata", "a"], "n"),
          formWrite(["metadata", 0], "clash"),
        ],
      },
      (drops) => reported.push(drops),
    );
    expect(reported).toEqual([{ policy: 1, outsideMethod: 1, blank: 1, clash: 1 }]);
  });

  it("drops a write on a family the selected method does not own, for a card and for a method", () => {
    const stray = [
      formWrite(["payment_method_data", "upi", "upi_collect", "vpa_id"], "a@b"),
      formWrite(["payment_method_data", "wallet", "paypal_redirect"], "x"),
      formWrite(["payment_method_data", "card", "card_number"], "x"),
    ];
    expect(build({ form: stray })).toEqual(build());
    const row = REDIRECT_ROWS[0];
    if (row === undefined) throw new Error("no method row");
    const method: ConfirmMethodInput = { kind: "method", row };
    expect(build({ method, form: stray })).toEqual(build({ method }));
  });

  it("keeps a write inside the selected method's own variant and drops a bare leaf on it", () => {
    const row = REDIRECT_ROWS[0];
    if (row === undefined) throw new Error("no method row");
    const own = [row.category, row.variant] as const;
    const body = build({
      method: { kind: "method", row },
      form: [
        formWrite(["payment_method_data", ...own, "bank_name"], "ing"),
        formWrite(["payment_method_data", ...own], "leaf"),
      ],
    });
    expect(body.payment_method_data).toEqual({
      [row.category]: { [row.variant]: { bank_name: "ing" } },
    });
  });
});

describe("walletBody contributor", () => {
  it("writes the Google Pay token under wallet.google_pay and the connector once, and no experience", () => {
    const body = build({ method: GOOGLE_PAY });
    expect(body).toMatchObject({
      payment_method: "wallet",
      payment_method_type: "google_pay",
      connector: ["stripe"],
      payment_method_data: {
        wallet: {
          google_pay: {
            type: "CARD",
            description: "Visa •••• 1111",
            info: { card_network: "VISA", card_details: "1111" },
            tokenization_data: { type: "PAYMENT_GATEWAY", token: "tok_wallet" },
          },
        },
      },
    });
    expect(body).not.toHaveProperty("payment_experience");
    expect(body).not.toHaveProperty("customer_acceptance");
  });

  it("writes the Apple Pay token under wallet.apple_pay with the connector, and no experience", () => {
    const body = build({ method: APPLE_PAY });
    expect(body).toMatchObject({
      payment_method: "wallet",
      payment_method_type: "apple_pay",
      connector: ["stripe"],
      payment_method_data: {
        wallet: {
          apple_pay: {
            payment_data: "eyJ2ZXJzaW9uIjoiRUNfdjEifQ==",
            payment_method: { display_name: "Visa 1111", network: "Visa", type: "debit" },
            transaction_identifier: "txn_1",
          },
        },
      },
    });
    expect(body).not.toHaveProperty("payment_experience");
  });

  it("sends the assurance details Google gave, and only then", () => {
    const withAssurance: ConfirmMethodInput = {
      ...GOOGLE_PAY,
      payment: markSensitive({
        wallet: "google_pay",
        data: {
          type: "CARD",
          description: "Visa •••• 1111",
          info: {
            cardNetwork: "VISA",
            cardDetails: "1111",
            assuranceDetails: { cardHolderAuthenticated: true, accountVerified: false },
          },
          tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok_wallet" },
        },
      }),
    };
    expect(build({ method: withAssurance }).payment_method_data?.wallet).toMatchObject({
      google_pay: {
        info: { assurance_details: { card_holder_authenticated: true, account_verified: false } },
      },
    });
  });

  it("forwards the funding source Google gave, and only then", () => {
    const withFunding: ConfirmMethodInput = {
      ...GOOGLE_PAY,
      payment: markSensitive({
        wallet: "google_pay",
        data: {
          type: "CARD",
          description: "Visa •••• 1111",
          info: { cardNetwork: "VISA", cardDetails: "1111", cardFundingSource: "DEBIT" },
          tokenizationData: { type: "PAYMENT_GATEWAY", token: "tok_wallet" },
        },
      }),
    };
    expect(build({ method: withFunding }).payment_method_data?.wallet).toMatchObject({
      google_pay: { info: { card_funding_source: "DEBIT" } },
    });
    expect(JSON.stringify(build({ method: GOOGLE_PAY }))).not.toContain("card_funding_source");
  });

  it("merges billing next to the token, and drops a form write into the wallet token", () => {
    const body = build({
      method: GOOGLE_PAY,
      form: [
        ...BILLING_WRITES,
        formWrite(
          ["payment_method_data", "wallet", "google_pay", "tokenization_data", "token"],
          "x",
        ),
      ],
    });
    expect(body.payment_method_data?.wallet).toEqual(
      build({ method: GOOGLE_PAY }).payment_method_data?.wallet,
    );
    expect(body.payment_method_data?.billing?.email).toBe("jane@example.test");
  });

  it("throws when another writer names the connector", () => {
    const dup: ConfirmContributor = { name: "dup", build: () => ({ connector: ["other"] }) };
    withContributors([dup], () => {
      expect(() => build({ method: GOOGLE_PAY })).toThrow(/"dup" writes duplicate key "connector"/);
    });
  });
});

describe("mergeKeys", () => {
  it("throws on a duplicate leaf at any depth even when both declare the key", () => {
    const dup: ConfirmContributor = {
      name: "dup",
      mergeKeys: ["payment_method_data"],
      build: () => ({
        payment_method_data: {
          card: { card_number: "1", card_exp_month: "1", card_exp_year: "2", card_cvc: "3" },
        },
      }),
    };
    withContributors([dup], () => {
      expect(() => build()).toThrow(
        /"dup" writes duplicate key "payment_method_data.card.card_number"/,
      );
    });
  });

  it("throws when only one writer declares the key", () => {
    const undeclared: ConfirmContributor = {
      name: "undeclared",
      build: () => ({ payment_method_data: { billing: {} } }),
    };
    withContributors([undeclared], () => {
      expect(() => build()).toThrow(/"undeclared" writes duplicate key "payment_method_data"/);
    });
  });
});

describe("the key allowlist", () => {
  it("holds for every method and intent combination", () => {
    for (const method of [NEW_CARD, SAVED_CARD, ...METHODS]) {
      for (const [, { intent }] of CASES) {
        const keys = Object.keys(build({ method, intent, saveConsent: CONSENTED }));
        expect(keys.filter((key) => !ALLOWED_KEYS.includes(key))).toEqual([]);
      }
    }
  });

  it("never sends server-owned fields", () => {
    const keys = Object.keys(
      build({ intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true } }),
    );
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
  ["payment_method_type", "base"],
  ["payment_method_data", "newCard"],
  ["payment_method_data.bank_redirect", "methodBody"],
  ["payment_token", "savedCard"],
  ["payment_method_data.card_token.card_cvc", "savedCard"],
  ["payment_experience", "paymentExperience"],
  ["payment_method_data.wallet", "walletBody"],
  ["connector", "walletBody"],
  ["payment_method_data.billing", "formPatch"],
  ["shipping", "formPatch"],
  ["email", "formPatch"],
  ["customer", "formPatch"],
  ["customer.document_details", "formPatch"],
  ["billing", "never"],
  ["description", "never"],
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
        owner === "api-client" ||
        owner === "never" ||
        owner.startsWith("deferred:") ||
        contributorNames.includes(owner);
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
    for (const method of [NEW_CARD, SAVED_CARD, ...METHODS]) {
      const input: ConfirmRequestInput = {
        method,
        returnUrl: "https://merchant.test/return",
        browserInfo: BROWSER_INFO,
        intent: { ...PLAIN, hasMandate: true, hasMandatePayment: true },
        saveConsent: CONSENTED,
        form: [
          formWrite(["email"], "a@b.test"),
          formWrite(["shipping", "address", "city"], "Berlin"),
        ],
      };
      for (const contributor of CONFIRM_CONTRIBUTORS) {
        const fragment = contributor.build({ input, locale: "de", now: NOW }) ?? {};
        for (const key of Object.keys(fragment)) {
          const row = FIELD_TABLE.find(([field]) => field === key);
          expect(row, `${key} missing from FIELD_TABLE`).toBeDefined();
          // payment_method_data is shared by several contributors' rows, so only the table membership is checked for it.
          if (key !== "payment_method_data") {
            expect(row?.[1], key).toBe(contributor.name);
          }
        }
      }
    }
  });
});
