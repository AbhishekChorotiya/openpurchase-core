// The dial codes cover the regions the form engine offers, no more and no fewer.
import dialCodes from "@openpurchase/assets/dial-codes.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import { COUNTRY_ALPHA2 } from "./country-alpha2.js";

describe("the dial codes", () => {
  it("have exactly one entry per region the form engine offers", () => {
    expect(Object.keys(dialCodes).sort()).toEqual([...COUNTRY_ALPHA2].sort());
  });
});
