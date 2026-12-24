// Tests for the E3 envelope reader and the table that picks each entry's wallet reader, over a recorded sandbox response (placeholder values) and hand-built variants.
import { describe, expect, it } from "vitest";

import {
  envelope,
  read,
  recordedApple,
  recordedGoogle,
  recordedPaypal,
  sample,
  withConnector,
  withNextAction,
  without,
} from "./session-tokens.fixtures.js";

// The most entries of an E3 answer that are read.
const MAX_SESSION_TOKEN_ENTRIES = 32;

describe("readSessionTokens on the recorded response", () => {
  it("reads the three wallets, sorted by connector then wallet", () => {
    const { tokens, issues } = read(sample);
    expect(issues).toEqual([]);
    expect(tokens?.unavailable).toEqual([]);
    expect(tokens?.entries.map(({ wallet, connector }) => [wallet, connector])).toEqual([
      ["paypal", "paypal"],
      ["apple_pay", "stripe"],
      ["google_pay", "stripe"],
    ]);
  });
});

describe("readSessionTokens per-entry reading", () => {
  it("keeps one entry per connector of a wallet and sorts them by name, whatever the response order", () => {
    const forward = read(
      envelope(
        withConnector(recordedApple, "adyen"),
        withConnector(recordedApple, "stripe"),
        withConnector(recordedApple, "checkout"),
      ),
    );
    const reversed = read(
      envelope(
        withConnector(recordedApple, "checkout"),
        withConnector(recordedApple, "stripe"),
        withConnector(recordedApple, "adyen"),
      ),
    );
    const names = forward.tokens?.entries.map(({ connector }) => connector);
    expect(names).toEqual(["adyen", "checkout", "stripe"]);
    expect(reversed.tokens).toEqual(forward.tokens);
  });

  it("reports no_session_token_received as unavailable without a wallet", () => {
    const { tokens, issues } = read(envelope({ wallet_name: "no_session_token_received" }));
    expect(tokens).toEqual({ entries: [], unavailable: [{ reason: "no_session_token" }] });
    expect(issues).toEqual([]);
  });

  it("drops an unknown wallet, reports it, and keeps the others", () => {
    const { tokens, issues } = read(
      envelope({ wallet_name: "future_wallet", version: "2" }, recordedPaypal),
    );
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["paypal"]);
    expect(issues).toEqual([
      { kind: "unknown_value", location: "session_token[].wallet_name", value: "future_wallet" },
    ]);
  });

  it("drops wallets the backend defines but the SDK does not support, without a report", () => {
    const { tokens, issues } = read(
      envelope(
        { wallet_name: "samsung_pay" },
        { wallet_name: "klarna" },
        { wallet_name: "click_to_pay" },
        recordedPaypal,
      ),
    );
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["paypal"]);
    expect(issues).toEqual([]);
  });

  it("drops a malformed entry with a path-only report and keeps the others", () => {
    const brokenGoogle = without(recordedGoogle, "merchant_info");
    const { tokens, issues } = read(envelope(brokenGoogle, recordedApple, recordedPaypal));
    expect(tokens?.entries.map(({ wallet }) => wallet)).toEqual(["paypal", "apple_pay"]);
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sessionTokens", path: "session_token[].merchant_info" },
    ]);
    expect(JSON.stringify(issues)).not.toContain("stripe");
  });

  it("drops an entry without a wallet_name or that is not an object", () => {
    const { tokens, issues } = read(envelope({ connector: "stripe" }, "apple_pay", null));
    expect(tokens).toEqual({ entries: [], unavailable: [] });
    expect(issues).toHaveLength(3);
    expect(issues[0]).toEqual({
      kind: "schema_mismatch",
      endpoint: "sessionTokens",
      path: "session_token[].wallet_name",
    });
  });

  it("reports a schema mismatch for a response without the entries array", () => {
    const { tokens, issues } = read({ payment_id: "pay_1", session_token: "none" });
    expect(tokens).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "sessionTokens", path: "session_token" },
    ]);
    expect(read(undefined).tokens).toBeUndefined();
  });

  it("reads at most the capped number of entries", () => {
    const entries = [...Array(MAX_SESSION_TOKEN_ENTRIES + 5).keys()].map((index) =>
      withConnector(recordedPaypal, `connector_${String(index).padStart(3, "0")}`),
    );
    expect(read(envelope(...entries)).tokens?.entries).toHaveLength(MAX_SESSION_TOKEN_ENTRIES);
  });
});

describe("readSessionTokens next actions", () => {
  it("marks eligibility_check and deny as unavailable without reporting a contract issue", () => {
    const { tokens, issues } = read(
      envelope(
        withNextAction(withConnector(recordedApple, "a"), "eligibility_check"),
        withNextAction(withConnector(recordedGoogle, "b"), {
          deny: { message: "blocked", code: "x" },
        }),
        withNextAction(withConnector(recordedPaypal, "c"), "eligibility_check"),
      ),
    );
    expect(tokens?.entries).toEqual([]);
    expect(tokens?.unavailable).toEqual([
      { wallet: "apple_pay", connector: "a", reason: "eligibility_check" },
      { wallet: "google_pay", connector: "b", reason: "denied" },
      { wallet: "paypal", connector: "c", reason: "eligibility_check" },
    ]);
    expect(issues).toEqual([]);
    expect(JSON.stringify(tokens)).not.toContain("blocked");
  });

  it("reports an unknown next action and marks the entry unavailable", () => {
    const { tokens, issues } = read(envelope(withNextAction(recordedPaypal, "teleport")));
    expect(tokens?.unavailable).toEqual([
      { wallet: "paypal", connector: "paypal", reason: "unsupported_next_action" },
    ]);
    expect(issues).toEqual([
      {
        kind: "unknown_value",
        location: "session_token[].sdk_next_action.next_action",
        value: "teleport",
      },
    ]);
  });
});
