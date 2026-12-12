import { describe, expect, it } from "vitest";
import { mergeFieldSpecs } from "./merge.js";
import { spec } from "./test-helpers.js";

describe("mergeFieldSpecs", () => {
  it("unions fields (required if any connector requires it)", () => {
    const { specs } = mergeFieldSpecs([
      [spec("billing.address.city")],
      [spec("billing.address.city"), spec("billing.address.zip")],
    ]);
    expect(specs.map((s) => s.id)).toEqual(["billing.address.city", "billing.address.zip"]);
  });

  it("takes the minimum order, ORs renderWhenPrefilled and keeps the first label", () => {
    const { specs } = mergeFieldSpecs([
      [spec("billing.address.city", { order: 300, label: { text: "A" } })],
      [
        spec("billing.address.city", {
          order: 200,
          renderWhenPrefilled: true,
          label: { text: "B" },
        }),
      ],
    ]);
    expect(specs[0]).toMatchObject({ order: 200, renderWhenPrefilled: true, label: { text: "A" } });
  });

  it("unites rules by rule id, first parameters win", () => {
    const { specs } = mergeFieldSpecs([
      [
        spec("billing.address.zip", {
          rules: [{ rule: "required" }, { rule: "max_length", value: 10 }],
        }),
      ],
      [
        spec("billing.address.zip", {
          rules: [
            { rule: "required" },
            { rule: "max_length", value: 20 },
            { rule: "regex", pattern: "^\\d+$" },
          ],
        }),
      ],
    ]);
    expect(specs[0]?.rules).toEqual([
      { rule: "required" },
      { rule: "max_length", value: 10 },
      { rule: "regex", pattern: "^\\d+$" },
    ]);
  });

  describe("options", () => {
    const country = (options?: string[]) => [
      spec("billing.address.country", options === undefined ? {} : { options }),
    ];

    it("intersects when every lister is non-empty", () => {
      const merged = mergeFieldSpecs([country(["US", "DE", "FR"]), country(["DE", "FR", "GB"])]);
      expect(merged.specs[0]?.options).toEqual(["DE", "FR"]);
      expect(merged.optionsConflicts).toBe(0);
    });

    it("falls back to the union and counts a conflict when nothing is shared", () => {
      const merged = mergeFieldSpecs([country(["DE"]), country(["US"])]);
      expect(merged.specs[0]?.options).toEqual(["DE", "US"]);
      expect(merged.optionsConflicts).toBe(1);
    });

    it("does not let a connector without options restrict the others", () => {
      const merged = mergeFieldSpecs([country([]), country(["DE"]), country(["US"])]);
      expect(merged.specs[0]?.options).toEqual(["DE", "US"]);
      expect(merged.optionsConflicts).toBe(0);
    });

    it("leaves options absent when nobody lists any", () => {
      const merged = mergeFieldSpecs([country(), country([])]);
      expect(merged.specs[0]?.options).toBeUndefined();
    });

    it("dedupes a single list", () => {
      expect(mergeFieldSpecs([country(["AT", "BE", "BE"])]).specs[0]?.options).toEqual([
        "AT",
        "BE",
      ]);
    });
  });
});
