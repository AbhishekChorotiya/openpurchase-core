// Tests for the entry choice: the same response gives the same connector whatever the order.
import { describe, expect, it } from "vitest";

import { googleEntryBody, paypalEntryBody, tokensOf } from "./wallets.fixtures.js";
import { selectEntry } from "./select-entry.js";

const forConnector = (connector: string, over: object = {}) => ({
  ...googleEntryBody,
  connector,
  ...over,
});

describe("selectEntry", () => {
  it("takes the first connector by name, whatever order the response came in", () => {
    const entries = [forConnector("stripe"), forConnector("adyen"), forConnector("cybersource")];
    const orders = [entries, [...entries].reverse(), [entries[1], entries[2], entries[0]]];
    for (const order of orders) {
      const selection = selectEntry(tokensOf(...order), "google_pay", "confirm");
      expect(selection).toMatchObject({ entry: { connector: "adyen" }, candidates: 3 });
    }
  });

  it("skips an entry that cannot run after the sheet and does not fall over to a worse one", () => {
    const eligibility = forConnector("adyen", {
      sdk_next_action: { next_action: "eligibility_check" },
    });
    const selection = selectEntry(
      tokensOf(eligibility, forConnector("stripe")),
      "google_pay",
      "confirm",
    );
    expect(selection).toMatchObject({ entry: { connector: "stripe" }, candidates: 1 });
  });

  it("gives the reason the backend gave when no entry is usable", () => {
    const delayed = {
      wallet_name: "google_pay",
      connector: "trustpay",
      delayed_session_token: true,
      sdk_next_action: { next_action: "confirm" },
    };
    expect(selectEntry(tokensOf(delayed), "google_pay", "confirm")).toEqual({
      reason: "delayed_session",
    });
  });

  it("says no_entry for a response without the wallet", () => {
    expect(selectEntry(tokensOf(), "google_pay", "confirm")).toEqual({ reason: "no_entry" });
  });

  it("takes the entries of the next action the wallet's adapter runs from", () => {
    const braintree = {
      ...paypalEntryBody,
      connector: "braintree",
      sdk_next_action: { next_action: "confirm" },
    };
    const tokens = tokensOf(braintree, paypalEntryBody);
    expect(selectEntry(tokens, "paypal", "post_session_tokens")).toMatchObject({
      entry: { connector: "paypal" },
      candidates: 1,
    });
    expect(selectEntry(tokensOf(braintree), "paypal", "post_session_tokens")).toEqual({
      reason: "no_entry",
    });
    expect(selectEntry(tokens, "google_pay", "confirm")).toEqual({ reason: "no_entry" });
  });
});
