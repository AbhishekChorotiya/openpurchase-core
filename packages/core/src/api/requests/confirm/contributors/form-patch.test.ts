// Tests for the confirm body's one normalisation of form values, by field kind, and for what it leaves out.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../../../forms/sealed.js";
import type { FieldKind, FormWrite } from "../../../../forms/types.js";
import type { ConfirmMethodInput } from "../confirm-request-input.js";
import { patchBody } from "./form-patch.js";

const w = (path: FormWrite["path"], value: string, kind: FieldKind = "text"): FormWrite => ({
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

describe("patchBody", () => {
  it("trims every value and uppercases a country by its kind or by its target name", () => {
    const { body } = patchBody(
      [
        w([...BILLING, "line1"], "  1 Main  "),
        w([...BILLING, "country"], " de ", "country"),
        w([...BILLING, "state"], " by ", "country"),
        // A target named `country` is uppercased even when the backend's render type left the field as text.
        w([...BILLING, "line2", "country"], " nl ", "text"),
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
      [w(["customer", "document_details", "dob"], " 1990-02-03 ", "date_of_birth")],
      SAVED,
      false,
    );
    expect(body).toEqual({ customer: { document_details: { dob: "1990-02-03" } } });
  });

  it("counts what it leaves out, by reason, without paths or values", () => {
    const { body, drops } = patchBody(
      [
        w(["amount"], "1"),
        w(["payment_method_data", "wallet", "paypal_redirect"], "x"),
        w([...BILLING, "line2"], "   "),
        w(["metadata", "note"], "n"),
        w(["metadata", 0], "clash"),
        w(["email"], "root@example.test", "email"),
      ],
      SAVED,
      true,
    );
    expect(drops).toEqual({ policy: 2, outsideMethod: 1, blank: 1, clash: 1 });
    expect(body).toEqual({ metadata: { note: "n" } });
    expect(JSON.stringify(drops)).not.toContain("root@example.test");
  });
});
