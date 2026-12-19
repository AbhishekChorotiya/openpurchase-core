// Tests for the E3 and E9 bodies.
import { describe, expect, it } from "vitest";

import {
  buildPostSessionTokensRequest,
  buildSessionTokensRequest,
} from "./session-tokens-request.js";

describe("wallet call bodies", () => {
  it("asks E3 for the payment's wallets, all of them when none is named", () => {
    expect(buildSessionTokensRequest("pay_1", ["apple_pay"])).toEqual({
      payment_id: "pay_1",
      wallets: ["apple_pay"],
    });
    expect(buildSessionTokensRequest("pay_1", [])).toEqual({ payment_id: "pay_1", wallets: [] });
  });

  it("names the wallet and the wallet method in E9", () => {
    expect(buildPostSessionTokensRequest("paypal")).toEqual({
      payment_method_type: "paypal",
      payment_method: "wallet",
    });
  });
});
