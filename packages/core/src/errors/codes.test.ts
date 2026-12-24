// Every error code has a text in the shared catalogs: a new code cannot ship without one.
import ar from "@openpurchase/assets/locales/ar.json" with { type: "json" };
import en from "@openpurchase/assets/locales/en.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import { OP_ERROR_TYPES } from "./codes.js";

const PREFIX = "error.";

describe("the catalogs' error strings", () => {
  it.each([
    { locale: "en", catalog: en },
    { locale: "ar", catalog: ar },
  ])("$locale has one for exactly the error codes", ({ catalog }) => {
    const named = Object.keys(catalog)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
    expect(named.sort()).toEqual(Object.keys(OP_ERROR_TYPES).sort());
  });
});
