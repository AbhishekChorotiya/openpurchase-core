import { describe, expect, it } from "vitest";
import recorded from "./recorded-write-paths.fixtures.json" with { type: "json" };
import { fieldIdOfTarget, isAllowedWritePath, parseTarget } from "./write-path.js";

const NO_EMAIL = { intentHasEmail: false };

describe("parseTarget", () => {
  it("parses dotted and bracketed paths into segments with numeric indexes", () => {
    expect(parseTarget("order_details[0].product_name")?.path).toEqual([
      "order_details",
      0,
      "product_name",
    ]);
  });

  it.each(["", "a..b", "a.__proto__.b", "constructor", "x.prototype"])("rejects %j", (raw) => {
    expect(parseTarget(raw)).toBeUndefined();
  });
});

describe("isAllowedWritePath", () => {
  it("allows billing, shipping, document details and other config-chosen paths", () => {
    expect(
      isAllowedWritePath(["payment_method_data", "billing", "address", "line1"], NO_EMAIL),
    ).toBe(true);
    expect(isAllowedWritePath(["shipping", "address", "city"], NO_EMAIL)).toBe(true);
    expect(isAllowedWritePath(["customer", "document_details", "document_type"], NO_EMAIL)).toBe(
      true,
    );
    expect(isAllowedWritePath(["metadata", "note"], NO_EMAIL)).toBe(true);
    expect(isAllowedWritePath(["order_details", 0, "product_name"], NO_EMAIL)).toBe(true);
  });

  it("allows the root email only when the intent has none", () => {
    expect(isAllowedWritePath(["email"], NO_EMAIL)).toBe(true);
    expect(isAllowedWritePath(["email"], { intentHasEmail: true })).toBe(false);
    expect(isAllowedWritePath(["email", "x"], NO_EMAIL)).toBe(false);
  });

  it.each([
    [["payment_method_data", "card", "card_number"]],
    [["payment_method_data", "card"]],
    [["payment_method_data"]],
    [["client_secret"]],
    [["payment_method"]],
    [["payment_method_type"]],
    [["payment_token"]],
    [["return_url"]],
    [["amount"]],
    [["currency"]],
    [["customer_id"]],
    [["confirm"]],
    [["mandate_data", "customer_acceptance", "online"]],
    [["customer_acceptance", "acceptance_type"]],
    [["browser_info", "user_agent"]],
    [["shipping", "__proto__", "x"]],
    [["constructor"]],
    [["a", "prototype"]],
    [["shipping", -1, "x"]],
    [["shipping", 1.5, "x"]],
    [["shipping", "", "x"]],
    [[]],
  ])("rejects %j", (path) => {
    expect(isAllowedWritePath(path, NO_EMAIL)).toBe(false);
  });

  it("rejects segments that are neither strings nor numbers", () => {
    const withNull = ["shipping", null];
    const withObject = ["shipping", {}];
    expect(isAllowedWritePath(withNull, NO_EMAIL)).toBe(false);
    expect(isAllowedWritePath(withObject, NO_EMAIL)).toBe(false);
  });
});

describe("the whole denylist", () => {
  it.each([
    "client_secret",
    "payment_method",
    "payment_method_type",
    "payment_token",
    "return_url",
    "amount",
    "currency",
    "customer_id",
    "confirm",
    "mandate_data",
    "customer_acceptance",
    "browser_info",
    "setup_future_usage",
    "off_session",
    "profile_id",
    "merchant_id",
    "payment_id",
    "business_country",
    "business_label",
    "capture_method",
    "authentication_type",
    "routing",
    "connector",
    "merchant_connector_details",
    "request_external_three_ds_authentication",
    "payment_link",
  ])("denies the root %s, alone and nested", (root) => {
    expect(isAllowedWritePath([root], NO_EMAIL)).toBe(false);
    expect(isAllowedWritePath([root, "x"], NO_EMAIL)).toBe(false);
  });

  it.each(["card", "card_token"])("denies payment_method_data.%s and below", (key) => {
    expect(isAllowedWritePath(["payment_method_data", key], NO_EMAIL)).toBe(false);
    expect(isAllowedWritePath(["payment_method_data", key, "x"], NO_EMAIL)).toBe(false);
  });

  it("keeps metadata and array indexes up to a cap allowed", () => {
    expect(isAllowedWritePath(["metadata", "a", "b"], NO_EMAIL)).toBe(true);
    expect(isAllowedWritePath(["order_details", 99, "x"], NO_EMAIL)).toBe(true);
    expect(isAllowedWritePath(["order_details", 100, "x"], NO_EMAIL)).toBe(false);
  });
});

describe("fieldIdOfTarget", () => {
  it("drops the payment_method_data prefix", () => {
    expect(fieldIdOfTarget({ path: ["payment_method_data", "billing", "email"] })).toBe(
      "billing.email",
    );
    expect(fieldIdOfTarget({ path: ["shipping", "email"] })).toBe("shipping.email");
  });

  it("keeps a root billing path distinct from payment_method_data.billing", () => {
    const root = fieldIdOfTarget({ path: ["billing", "address", "line1"] });
    const nested = fieldIdOfTarget({
      path: ["payment_method_data", "billing", "address", "line1"],
    });
    expect(root).not.toBe(nested);
  });
});

// Public field ids (ADR-061): the ids below are what merchants receive and may not change without an ADR and a changeset.
describe("public field ids of the recorded non-card write paths", () => {
  it.each(Object.values(recorded))("$path keeps its id", ({ path, id }) => {
    const target = parseTarget(path);
    expect(target).toBeDefined();
    expect(target && fieldIdOfTarget(target)).toBe(id);
  });
});
