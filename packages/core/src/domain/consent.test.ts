import { describe, expect, it } from "vitest";

import { acceptanceToSend, consentFor, hasMandateIntent } from "./consent.js";
import type { ConsentInput } from "./consent.js";

const PLAIN: ConsentInput = {
  hasMandate: false,
  isGuest: false,
  saveSupport: "yes",
  method: "newCard",
};

describe("consentFor", () => {
  it("offers to save a new card the backend can save", () => {
    expect(consentFor(PLAIN)).toEqual({ kind: "save", support: "yes" });
    expect(consentFor({ ...PLAIN, saveSupport: "some-connectors" })).toEqual({
      kind: "save",
      support: "some-connectors",
    });
  });

  it("offers nothing for a guest, a saved card or a method that cannot be saved", () => {
    expect(consentFor({ ...PLAIN, isGuest: true })).toEqual({ kind: "none" });
    expect(consentFor({ ...PLAIN, method: "savedCard" })).toEqual({ kind: "none" });
    expect(consentFor({ ...PLAIN, saveSupport: "no" })).toEqual({ kind: "none" });
  });

  it("makes a mandate win for every card and for a guest", () => {
    const overs: Partial<ConsentInput>[] = [
      {},
      { method: "savedCard" },
      { isGuest: true },
      { saveSupport: "no" },
    ];
    for (const over of overs) {
      expect(consentFor({ ...PLAIN, ...over, hasMandate: true })).toEqual({ kind: "mandate" });
    }
  });

  it("gives a non-card method no consent, mandate or not", () => {
    expect(consentFor({ ...PLAIN, method: "method" })).toEqual({ kind: "none" });
    expect(consentFor({ ...PLAIN, method: "method", hasMandate: true })).toEqual({ kind: "none" });
  });
});

describe("acceptanceToSend", () => {
  it("sends a mandate always, a save only when ticked, and nothing for none", () => {
    expect(acceptanceToSend({ kind: "mandate" }, { isChecked: false })).toBe(true);
    expect(acceptanceToSend({ kind: "save", support: "yes" }, { isChecked: true })).toBe(true);
    expect(acceptanceToSend({ kind: "save", support: "yes" }, { isChecked: false })).toBe(false);
    expect(acceptanceToSend({ kind: "none" }, { isChecked: true })).toBe(false);
  });
});

describe("hasMandateIntent", () => {
  it("is true for a setup or new mandate and for a mandate payment, false otherwise", () => {
    const none = { paymentType: undefined, hasMandatePayment: false };
    expect(hasMandateIntent({ ...none, paymentType: "setup_mandate" })).toBe(true);
    expect(hasMandateIntent({ ...none, paymentType: "new_mandate" })).toBe(true);
    expect(hasMandateIntent({ ...none, hasMandatePayment: true })).toBe(true);
    expect(hasMandateIntent({ ...none, paymentType: "normal" })).toBe(false);
    expect(hasMandateIntent(none)).toBe(false);
  });
});
