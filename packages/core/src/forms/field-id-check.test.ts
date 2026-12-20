import { describe, expect, it } from "vitest";
import { checkPinnedFieldIds } from "./field-id-check.js";
import { PINNED, UNCHANGED, recordedConfig } from "./field-id-check.fixtures.js";

const BILLING = "dynamic_fields.billing.email._confirm_request_write_path";
const SHIPPING = "dynamic_fields.shipping.email._confirm_request_write_path";

describe("checkPinnedFieldIds", () => {
  it("passes when every pinned id derives from the same write path", () => {
    expect(checkPinnedFieldIds(recordedConfig(UNCHANGED), PINNED)).toEqual({
      problems: [],
      added: [],
    });
  });

  it("fails when a write path moved to a different id", () => {
    const moved = { ...UNCHANGED, [BILLING]: "payment_method_data.customer.email" };
    const { problems } = checkPinnedFieldIds(recordedConfig(moved), PINNED);
    expect(problems).toEqual([
      "billing.email: write path payment_method_data.customer.email gives id customer.email, pinned billing.email",
    ]);
  });

  it("fails when a pinned base has no write path any more", () => {
    const without = Object.fromEntries(
      Object.entries(UNCHANGED).filter(([key]) => key !== SHIPPING),
    );
    const { problems } = checkPinnedFieldIds(recordedConfig(without), PINNED);
    expect(problems).toEqual(["shipping.email: no write path any more (was id shipping.email)"]);
  });

  it("fails when a context override sets a pinned write path", () => {
    const config = recordedConfig(UNCHANGED, { "country=DE": { [SHIPPING]: "shipping.mail" } });
    const { problems } = checkPinnedFieldIds(config, PINNED);
    expect(problems).toEqual(["shipping.email: a context override sets its write path"]);
  });

  it("lists a new non-card base without failing", () => {
    const added = {
      ...UNCHANGED,
      "dynamic_fields.shipping.phone._confirm_request_write_path": "shipping.phone",
    };
    expect(checkPinnedFieldIds(recordedConfig(added), PINNED)).toEqual({
      problems: [],
      added: ["shipping.phone"],
    });
  });

  it("rejects a recording without overrides with a clear schema error", () => {
    expect(() => checkPinnedFieldIds({ raw_configs: { default_configs: {} } }, PINNED)).toThrow(
      /overrides/,
    );
  });
});
