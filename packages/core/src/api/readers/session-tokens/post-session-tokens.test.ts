// Tests for the E9 reader.
import { describe, expect, it } from "vitest";

import type { ContractIssue } from "../../tolerant.js";
import { readPostSessionTokens } from "./post-session-tokens.js";

const postBase = { payment_id: "pay_1", status: "requires_confirmation" };

describe("readPostSessionTokens", () => {
  const readPost = (body: unknown) => {
    const issues: ContractIssue[] = [];
    return { result: readPostSessionTokens(body, (issue) => issues.push(issue)), issues };
  };

  it("reads the order id of invoke_sdk_client when it says to confirm", () => {
    const { result, issues } = readPost({
      ...postBase,
      next_action: {
        type: "invoke_sdk_client",
        next_action_data: { next_action: "confirm", order_id: "ORDER-1" },
      },
    });
    expect(result).toEqual({ status: "requires_confirmation", orderId: "ORDER-1" });
    expect(issues).toEqual([]);
  });

  it("gives no order id for another next action, whatever the id", () => {
    const { result } = readPost({
      ...postBase,
      next_action: {
        type: "invoke_sdk_client",
        next_action_data: { next_action: "complete_authorize", order_id: "ORDER-1" },
      },
    });
    expect(result).toEqual({ status: "requires_confirmation" });
  });

  it("returns no order id when next_action is absent, null or another type", () => {
    for (const nextAction of [undefined, null, { type: "redirect_to_url", url: "x" }]) {
      const { result } = readPost({ ...postBase, next_action: nextAction });
      expect(result).toEqual({ status: "requires_confirmation" });
    }
  });

  it("keeps a next action that is not a string out, and an empty order id", () => {
    const { result } = readPost({
      ...postBase,
      next_action: {
        type: "invoke_sdk_client",
        next_action_data: { next_action: { deny: {} }, order_id: "" },
      },
    });
    expect(result).toEqual({ status: "requires_confirmation" });
  });

  it("reports an invoke_sdk_client without its data and an unknown status", () => {
    const missing = readPost({ ...postBase, next_action: { type: "invoke_sdk_client" } });
    expect(missing.result).toBeUndefined();
    expect(missing.issues).toEqual([
      {
        kind: "schema_mismatch",
        endpoint: "postSessionTokens",
        path: "next_action.next_action_data",
      },
    ]);

    const unknown = readPost({ ...postBase, status: "brand_new" });
    expect(unknown.result).toEqual({ status: "processing" });
    expect(unknown.issues).toEqual([
      { kind: "unknown_value", location: "status", value: "brand_new" },
    ]);
  });

  it("reports a response without a payment id", () => {
    const { result, issues } = readPost({ status: "requires_confirmation" });
    expect(result).toBeUndefined();
    expect(issues).toEqual([
      { kind: "schema_mismatch", endpoint: "postSessionTokens", path: "payment_id" },
    ]);
  });
});
