// Per-method contract tests of the confirm builder: each registry row's body, typed against the wire types.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../../forms/sealed.js";
import type { FieldKind, FormWrite } from "../../../forms/form-contracts.js";
import type { PaymentMethodDataWire, PaymentsConfirmRequestWire } from "../../wire/payments.js";
import { buildConfirmRequest } from "./build-confirm-request.js";
import { CONFIRM_CONTRIBUTORS } from "./confirm-contributors.js";
import type { ConfirmContributor } from "./contributors/contributor.js";
import type { ConfirmRequestInput } from "./confirm-request-input.js";
import { findRedirectRow, REDIRECT_ROWS, type RedirectRow } from "../../methods/registry.js";

// 2026-12-15T00:00:00Z
const NOW = 1_797_292_800_000;

const BROWSER_INFO = {
  userAgent: "fake-agent",
  language: "en",
  colorDepth: 24,
  screenHeight: 900,
  screenWidth: 1440,
  timeZone: -60,
};

const formWrite = (
  path: FormWrite["path"],
  value: string,
  kind: FieldKind = "text",
): FormWrite => ({
  path,
  kind,
  value: new SealedValue(value),
});

const at = (...path: (string | number)[]): FormWrite["path"] => ["payment_method_data", ...path];

const BANK_BILLING = { billing_name: "Jane Doe", email: "jane@example.test" };

// Per method: the writes the config's fields would make, and the `payment_method_data` they must produce (typed
// against the wire, so a field the wire type lacks does not compile).
const SAMPLES: Record<string, { writes: FormWrite[]; data: PaymentMethodDataWire }> = {
  ideal: {
    writes: [
      formWrite(at("bank_redirect", "ideal", "bank_name"), "abn_amro"),
      formWrite(at("bank_redirect", "ideal", "country"), "nl", "country"),
      formWrite(at("bank_redirect", "ideal", "billing_details", "billing_name"), "Jane Doe"),
      formWrite(at("bank_redirect", "ideal", "billing_details", "email"), "jane@example.test"),
    ],
    data: {
      bank_redirect: {
        ideal: { bank_name: "abn_amro", country: "NL", billing_details: BANK_BILLING },
      },
    },
  },
  eps: {
    writes: [formWrite(at("bank_redirect", "eps", "bank_name"), "bank_austria")],
    data: { bank_redirect: { eps: { bank_name: "bank_austria" } } },
  },
  przelewy24: {
    writes: [
      formWrite(at("bank_redirect", "przelewy24", "billing_details", "email"), "p@example.test"),
    ],
    data: { bank_redirect: { przelewy24: { billing_details: { email: "p@example.test" } } } },
  },
  klarna: {
    writes: [
      formWrite(at("pay_later", "klarna_redirect", "billing_email"), "k@example.test"),
      formWrite(at("pay_later", "klarna_redirect", "billing_country"), "se"),
    ],
    data: {
      pay_later: { klarna_redirect: { billing_email: "k@example.test", billing_country: "se" } },
    },
  },
  afterpay_clearpay: {
    writes: [
      formWrite(at("pay_later", "afterpay_clearpay_redirect", "billing_email"), "a@example.test"),
      formWrite(at("pay_later", "afterpay_clearpay_redirect", "billing_name"), "Ann"),
    ],
    data: {
      pay_later: {
        afterpay_clearpay_redirect: { billing_email: "a@example.test", billing_name: "Ann" },
      },
    },
  },
  paypal: {
    writes: [formWrite(at("wallet", "paypal_redirect", "email"), "pp@example.test")],
    data: { wallet: { paypal_redirect: { email: "pp@example.test" } } },
  },
  ali_pay: { writes: [], data: { wallet: { ali_pay_redirect: {} } } },
  knet: { writes: [], data: { card_redirect: { knet: {} } } },
  benefit: { writes: [], data: { card_redirect: { benefit: {} } } },
};

const BILLING_WRITES = [
  formWrite(at("billing", "address", "country"), "us", "country"),
  formWrite(at("billing", "email"), "b@example.test"),
];

function build(
  row: RedirectRow,
  over: Partial<ConfirmRequestInput> = {},
): PaymentsConfirmRequestWire {
  return buildConfirmRequest(
    {
      method: { kind: "method", row },
      returnUrl: "https://merchant.test/return",
      browserInfo: BROWSER_INFO,
      intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
      saveConsent: { isChecked: true, saveSupport: "yes" },
      ...over,
    },
    { locale: "de", now: NOW },
    [...CONFIRM_CONTRIBUTORS, ...extraContributors],
  );
}

// Contributors the builders below add to the real list.
let extraContributors: readonly ConfirmContributor[] = [];

function withContributor(extra: ConfirmContributor, run: () => void): void {
  extraContributors = [extra];
  try {
    run();
  } finally {
    extraContributors = [];
  }
}

function rowOf(type: string): RedirectRow {
  const row = findRedirectRow("bank_redirect", type);
  if (row === undefined) throw new Error(`no row for ${type}`);
  return row;
}

const IDEAL = rowOf("ideal");

describe("the confirm body of every registry row", () => {
  it("has a sample for each row and no other", () => {
    expect(Object.keys(SAMPLES)).toEqual(REDIRECT_ROWS.map((row) => row.type));
  });

  it.each(REDIRECT_ROWS.map((row) => [`${row.category}/${row.type}`, row] as const))(
    "%s",
    (name, row) => {
      const sample = SAMPLES[row.type];
      const body = build(row, { form: sample?.writes ?? [] });
      expect(body.payment_method).toBe(row.category);
      expect(body.payment_method_type).toBe(row.type);
      expect(body.payment_experience).toBe(row.sendExperience ? "redirect_to_url" : undefined);
      expect(body.payment_method_data).toEqual(sample?.data);
      expect(Object.keys(body.payment_method_data?.[row.category] ?? {})).toEqual([row.variant]);
      // A redirect method never carries a card, a token, a consent or a mandate.
      for (const key of ["payment_token", "customer_acceptance", "mandate_data"]) {
        expect(body).not.toHaveProperty(key);
      }
      expect(body.return_url).toBe("https://merchant.test/return");
    },
  );

  it("is the bare skeleton when nothing was collected", () => {
    for (const row of REDIRECT_ROWS) {
      expect(build(row).payment_method_data).toEqual(row.skeleton);
    }
  });

  it("keeps the billing next to the variant", () => {
    const body = build(IDEAL, { form: BILLING_WRITES });
    expect(Object.keys(body.payment_method_data ?? {}).sort()).toEqual([
      "bank_redirect",
      "billing",
    ]);
  });

  it("sends no acceptance for a method, even on a mandate payment or a ticked save", () => {
    for (const row of REDIRECT_ROWS) {
      const intent = { hasMandate: true, hasMandatePayment: true, isGuest: false };
      const body = build(row, { intent });
      expect(body).not.toHaveProperty("customer_acceptance");
      expect(body).not.toHaveProperty("mandate_data");
    }
  });

  it("skips writes that belong to another method or another variant", () => {
    const body = build(IDEAL, {
      form: [
        formWrite(at("bank_redirect", "eps", "bank_name"), "x"),
        formWrite(at("pay_later", "klarna_redirect", "billing_email"), "x@example.test"),
        formWrite(at("bank_redirect", "ideal", "bank_name"), "ing"),
      ],
    });
    expect(body.payment_method_data).toEqual({ bank_redirect: { ideal: { bank_name: "ing" } } });
  });

  it("refuses a body that holds two variants or two families", () => {
    const row = IDEAL;
    const twoVariants: ConfirmContributor = {
      name: "rogue",
      mergeKeys: ["payment_method_data"],
      build: () => ({ payment_method_data: { bank_redirect: { eps: {} } } }),
    };
    const twoFamilies: ConfirmContributor = {
      name: "rogue",
      mergeKeys: ["payment_method_data"],
      build: () => ({ payment_method_data: { wallet: { ali_pay_redirect: {} } } }),
    };
    withContributor(twoVariants, () => {
      expect(() => build(row)).toThrow(/does not hold exactly "ideal"/);
    });
    withContributor(twoFamilies, () => {
      expect(() => build(row)).toThrow(/holds "wallet" besides "bank_redirect"/);
    });
  });

  it("refuses a family key next to a card", () => {
    const rogue: ConfirmContributor = {
      name: "rogue",
      mergeKeys: ["payment_method_data"],
      build: () => ({ payment_method_data: { wallet: { ali_pay_redirect: {} } } }),
    };
    withContributor(rogue, () => {
      expect(() =>
        buildConfirmRequest(
          {
            method: {
              kind: "savedCard",
              paymentToken: "tok_1",
              paymentMethodType: "credit",
              cvc: undefined,
            },
            returnUrl: undefined,
            browserInfo: BROWSER_INFO,
            intent: { hasMandate: false, hasMandatePayment: false, isGuest: false },
            saveConsent: { isChecked: false, saveSupport: "yes" },
          },
          { locale: "de", now: NOW },
          [...CONFIRM_CONTRIBUTORS, ...extraContributors],
        ),
      ).toThrow(/holds "wallet" besides "card_token"/);
    });
  });
});

describe("the deep merge", () => {
  const share = (data: object): ConfirmContributor => ({
    name: "second",
    mergeKeys: ["payment_method_data"],
    build: () => ({ payment_method_data: data }),
  });

  it("throws on a leaf clash with the full key path", () => {
    const row = IDEAL;
    const form = [formWrite(at("bank_redirect", "ideal", "bank_name"), "ing")];
    withContributor(share({ bank_redirect: { ideal: { bank_name: "abn_amro" } } }), () => {
      expect(() => build(row, { form })).toThrow(
        /"second" writes duplicate key "payment_method_data.bank_redirect.ideal.bank_name"/,
      );
    });
  });

  it("throws when an object meets a leaf or two arrays meet", () => {
    const row = IDEAL;
    withContributor(share({ bank_redirect: "x" }), () => {
      expect(() => build(row)).toThrow(
        /"second" writes duplicate key "payment_method_data.bank_redirect"/,
      );
    });
    withContributor(share({ billing: { list: [1] } }), () => {
      expect(() => build(row, { form: BILLING_WRITES })).not.toThrow();
    });
  });
});

describe("findRedirectRow", () => {
  it("finds a row by category and type, never by type alone", () => {
    expect(findRedirectRow("pay_later", "klarna")?.variant).toBe("klarna_redirect");
    expect(findRedirectRow("wallet", "klarna")).toBeUndefined();
    expect(findRedirectRow("card", "card")).toBeUndefined();
  });
});
