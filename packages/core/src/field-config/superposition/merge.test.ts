import { describe, expect, it } from "vitest";
import { mergeFieldSpecs } from "./merge.js";
import { spec } from "../../forms/forms.fixtures.js";

describe("mergeFieldSpecs", () => {
  it("unions fields (required if any connector requires it)", () => {
    const { specs } = mergeFieldSpecs([
      [spec("billing.address.city")],
      [spec("billing.address.city"), spec("billing.address.zip")],
    ]);
    expect(specs.map((s) => s.id)).toEqual(["billing.address.city", "billing.address.zip"]);
  });

  it("takes the minimum order, ORs shouldRenderWhenPrefilled and keeps the first label", () => {
    const { specs } = mergeFieldSpecs([
      [spec("billing.address.city", { order: 300, label: { text: "A" } })],
      [
        spec("billing.address.city", {
          order: 200,
          shouldRenderWhenPrefilled: true,
          label: { text: "B" },
        }),
      ],
    ]);
    expect(specs[0]).toMatchObject({
      order: 200,
      shouldRenderWhenPrefilled: true,
      label: { text: "A" },
    });
  });

  it("unites rules by rule id; max_length carries the minimum", () => {
    const { specs } = mergeFieldSpecs([
      [
        spec("billing.address.zip", {
          maxLength: 10,
          rules: [{ rule: "required" }, { rule: "max_length", value: 10 }],
        }),
      ],
      [
        spec("billing.address.zip", {
          maxLength: 20,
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

  it("takes the minimum maxLength and one max_length rule with that value", () => {
    const withMax = (value: number) =>
      spec("billing.address.zip", {
        maxLength: value,
        rules: [{ rule: "required" }, { rule: "max_length", value }],
      });
    const { specs } = mergeFieldSpecs([[withMax(20)], [withMax(10)], [withMax(255)]]);
    expect(specs[0]?.maxLength).toBe(10);
    expect(specs[0]?.rules).toEqual([{ rule: "required" }, { rule: "max_length", value: 10 }]);
  });

  it("keeps every distinct regex and dedupes an identical one", () => {
    const withRegex = (pattern: string) =>
      spec("billing.address.zip", { rules: [{ rule: "required" }, { rule: "regex", pattern }] });
    const { specs } = mergeFieldSpecs([
      [withRegex("^\\d+$")],
      [withRegex("^.{5}$")],
      [withRegex("^\\d+$")],
    ]);
    expect(specs[0]?.rules).toEqual([
      { rule: "required" },
      { rule: "regex", pattern: "^\\d+$" },
      { rule: "regex", pattern: "^.{5}$" },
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

    it("leaves the field unrestricted when any connector lists no options", () => {
      for (const sets of [
        [country([]), country(["DE"]), country(["US"])],
        [country(["DE"]), country()],
      ]) {
        const merged = mergeFieldSpecs(sets);
        expect(merged.specs[0]?.options).toBeUndefined();
        expect(merged.optionsConflicts).toBe(0);
      }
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
