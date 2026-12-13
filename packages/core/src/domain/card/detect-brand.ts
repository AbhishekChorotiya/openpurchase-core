// Brand detection from a card number prefix.
import creditCardType from "credit-card-type";

import type { CardBrand } from "../../public/card-brand.js";
import { brandFromLibraryType } from "./brands.js";

export interface BrandMatch {
  readonly brand: CardBrand;
  /** `certain` when one brand fits; `possible` when the prefix is ambiguous. */
  readonly certainty: "certain" | "possible";
}

/** Brands that fit the digits typed so far, strongest match first. Brands we do not support are dropped. */
export function detectBrand(pan: string): readonly BrandMatch[] {
  const digits = pan.replace(/\D/g, "");
  if (digits === "") return [];
  const brands = creditCardType(digits)
    .map((match) => brandFromLibraryType(match.type))
    .filter((brand): brand is CardBrand => brand !== undefined);
  const certainty = brands.length === 1 ? "certain" : "possible";
  return brands.map((brand) => ({ brand, certainty }));
}
