// Tests for the tokenize request body: the card, the billing, the consent that is only ever the merchant's.
import { describe, expect, it } from "vitest";

import { SealedValue } from "../../../forms/sealed.js";
import type { FormWrite } from "../../../forms/form-contracts.js";
import { markSensitive } from "../../../lib/brand.js";
import type { WriteDrops } from "../confirm/contributors/contributor.js";
import { buildTokenizeRequest } from "./tokenize-request.js";

const CARD = markSensitive({
  number: "4242424242424242",
  expiryMonth: "12",
  expiryYear: "2030",
  cvc: "123",
});
const NOW = Date.UTC(2026, 11, 20, 10, 0, 0, 123);
const write = (path: FormWrite["path"], value: string): FormWrite => ({
  path,
  kind: "text",
  value: new SealedValue(value),
});

describe("buildTokenizeRequest", () => {
  it("sends the card as a card and nothing else, with the CVC and no consent, browser info or subtype", () => {
    expect(buildTokenizeRequest({ card: CARD }, { now: NOW })).toEqual({
      payment_method_type: "card",
      payment_method_data: {
        card: {
          card_number: "4242424242424242",
          card_exp_month: "12",
          card_exp_year: "2030",
          card_cvc: "123",
        },
      },
    });
  });

  it("sends the holder name when there is one", () => {
    const card = markSensitive({
      ...{ number: "4242", expiryMonth: "1", expiryYear: "2031", cvc: "1" },
      holderName: "Jane Doe",
    });
    expect(
      buildTokenizeRequest({ card }, { now: NOW }).payment_method_data.card.card_holder_name,
    ).toBe("Jane Doe");
  });

  it("sends the merchant's acceptance with the clock's time and the user agent, without an ip_address", () => {
    const body = buildTokenizeRequest(
      { card: CARD, acceptance: { userAgent: "UA/1" } },
      { now: NOW },
    );
    expect(body.customer_acceptance).toEqual({
      acceptance_type: "online",
      accepted_at: "2026-12-20T10:00:00.123Z",
      online: { user_agent: "UA/1" },
    });
    expect(JSON.stringify(body)).not.toContain("ip_address");
  });

  it("writes the billing details of the form and drops every other target, counting the drops", () => {
    const drops: WriteDrops[] = [];
    const body = buildTokenizeRequest(
      {
        card: CARD,
        form: [
          write(["payment_method_data", "billing", "address", "line1"], " 1 Main "),
          write(["payment_method_data", "billing", "email"], "a@b.co"),
          // Not billing details: a card key, a wallet, the payment's own keys.
          write(["payment_method_data", "card", "card_number"], "1111"),
          write(["payment_method_data", "wallet", "x"], "y"),
          write(["payment_method_type"], "wallet"),
          write(["customer_acceptance", "accepted_at"], "never"),
        ],
      },
      { now: NOW, onDrops: (reported) => drops.push(reported) },
    );
    expect(body.payment_method_data.billing).toEqual({
      address: { line1: "1 Main" },
      email: "a@b.co",
    });
    expect(body.payment_method_data.card.card_number).toBe("4242424242424242");
    expect(body.payment_method_type).toBe("card");
    expect(body.customer_acceptance).toBeUndefined();
    expect(drops).toEqual([{ policy: 3, outsideMethod: 1, blank: 0, clash: 0 }]);
  });

  it("does not carry a root key a form wrote (shipping, email)", () => {
    const body = buildTokenizeRequest(
      {
        card: CARD,
        form: [write(["shipping", "address", "city"], "Berlin"), write(["email"], "a@b.co")],
      },
      { now: NOW },
    );
    expect(Object.keys(body).sort()).toEqual(["payment_method_data", "payment_method_type"]);
  });
});
