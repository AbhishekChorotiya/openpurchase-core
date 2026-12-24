// Tests for the confirm body's one normalisation of form values, by field kind, and for what it leaves out.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../../../forms/sealed.js";
import type { FieldKind, FormWrite } from "../../../../forms/form-contracts.js";
import type { ConfirmMethodInput } from "../confirm-request-input.js";
import { markSensitive } from "../../../../lib/brand.js";
import type { CardFormContext, WriteDrops } from "./contributor.js";
import { formPatchContributor } from "./form-patch.js";
import { newCardContributor } from "./new-card.js";

const formWrite = (
  path: FormWrite["path"],
  value: string,
  kind: FieldKind = "text",
): FormWrite => ({
  path,
  kind,
  value: new SealedValue(value),
});

// A saved card: no row, so only billing details are written under `payment_method_data`.
const SAVED: ConfirmMethodInput = {
  kind: "savedCard",
  paymentToken: "tok_1",
  paymentMethodType: undefined,
  cvc: undefined,
};

const BILLING = ["payment_method_data", "billing", "address"] as const;

// The contributor over these writes alone: its body and what it reports as left out.
function patchBody(writes: readonly FormWrite[], method: ConfirmMethodInput, hasEmail: boolean) {
  let drops: WriteDrops | undefined;
  const body = formPatchContributor.build({
    input: { method, form: writes, intent: { hasEmail } },
    onDrops: (counts) => {
      drops = counts;
    },
  });
  return { body, drops };
}

describe("formPatchContributor", () => {
  it("trims every value and uppercases a country by its kind or by its target name", () => {
    const { body } = patchBody(
      [
        formWrite([...BILLING, "line1"], "  1 Main  "),
        formWrite([...BILLING, "country"], " de ", "country"),
        formWrite([...BILLING, "state"], " by ", "country"),
        // A target named `country` is uppercased even when the backend's render type left the field as text.
        formWrite([...BILLING, "line2", "country"], " nl ", "text"),
      ],
      SAVED,
      false,
    );
    expect(body).toEqual({
      payment_method_data: {
        billing: {
          address: { line1: "1 Main", country: "DE", state: "BY", line2: { country: "NL" } },
        },
      },
    });
  });

  it("writes a date of birth as ISO", () => {
    const { body } = patchBody(
      [formWrite(["customer", "document_details", "dob"], " 1990-02-03 ", "date_of_birth")],
      SAVED,
      false,
    );
    expect(body).toEqual({ customer: { document_details: { dob: "1990-02-03" } } });
  });

  it("counts what it leaves out, by reason, without paths or values", () => {
    const { body, drops } = patchBody(
      [
        formWrite(["amount"], "1"),
        formWrite(["payment_method_data", "wallet", "paypal_redirect"], "x"),
        formWrite([...BILLING, "line2"], "   "),
        formWrite(["metadata", "note"], "n"),
        formWrite(["metadata", 0], "clash"),
        formWrite(["email"], "root@example.test", "email"),
      ],
      SAVED,
      true,
    );
    expect(drops).toEqual({ policy: 2, outsideMethod: 1, blank: 1, clash: 1 });
    expect(body).toEqual({ metadata: { note: "n" } });
    expect(JSON.stringify(drops)).not.toContain("root@example.test");
  });
});

describe("the card and form contributors", () => {
  // A request without a payment intent (a tokenization): the method, the form and the contacts are all they read.
  const context: CardFormContext = {
    input: {
      method: {
        kind: "newCard",
        card: markSensitive({
          number: "4242424242424242",
          expiryMonth: "12",
          expiryYear: "30",
          cvc: "123",
        }),
      },
      form: [formWrite([...BILLING, "line1"], "1 Main")],
    },
  };

  it("build from that alone", () => {
    expect(newCardContributor.build(context)).toEqual({
      payment_method_data: {
        card: {
          card_number: "4242424242424242",
          card_exp_month: "12",
          card_exp_year: "30",
          card_cvc: "123",
        },
      },
    });
    expect(formPatchContributor.build(context)).toEqual({
      payment_method_data: { billing: { address: { line1: "1 Main" } } },
    });
  });
});
