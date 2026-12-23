// Card brand table: wraps credit-card-type with the backend network name and per-brand rules.
import creditCardType from "credit-card-type";

import { recordFromKeys, typedKeys } from "../../lib/narrow.js";
import type { CardBrand } from "./card-brand.js";

export interface CardBrandSpec {
  readonly brand: CardBrand;
  /** Backend `CardNetwork` name; absent when the backend has no such network. */
  readonly wireNetwork?: string;
  /** credit-card-type id. */
  readonly libraryType: string;
  readonly panLengths: readonly number[];
  readonly cvcLength: number;
  /** Digit counts after which the display adds a space. */
  readonly gaps: readonly number[];
  /** Whether the PAN must pass the Luhn check. */
  readonly luhn: boolean;
}

const GAPS_4X4 = [4, 8, 12, 16];

// Networks the library lacks. Cartes Bancaires, Interac and eftpos have no prefixes of their own
// (their cards are co-badged with Visa or Mastercard), so they only come from the backend's co-badge lookup.
const REGISTERED_CARDS = [
  { niceType: "RuPay", type: "rupay", patterns: [60, 6521, 6522, 508, 82], lengths: [16], cvc: 3 },
  { niceType: "Cartes Bancaires", type: "cartes-bancaires", patterns: [], lengths: [16], cvc: 3 },
  { niceType: "Interac", type: "interac", patterns: [], lengths: [16], cvc: 3 },
  { niceType: "eftpos Australia", type: "eftpos-au", patterns: [], lengths: [16], cvc: 3 },
] as const;

for (const card of REGISTERED_CARDS) {
  creditCardType.addCard({
    niceType: card.niceType,
    type: card.type,
    patterns: [...card.patterns],
    gaps: GAPS_4X4,
    lengths: [...card.lengths],
    code: { name: "CVC", size: card.cvc },
  });
}

// Library gaps stop at 12; brands with 17-19 digit PANs group the 16th digit too.
for (const type of ["visa", "discover", "jcb", "unionpay", "maestro", "mir"]) {
  creditCardType.updateCard(type, { gaps: GAPS_4X4 });
}

type SpecInput = readonly [libraryType: string, wireNetwork: string | undefined, luhn: boolean];

// UnionPay: some legacy cards do not pass Luhn, so it is not enforced.
const SPEC_INPUTS = {
  visa: ["visa", "Visa", true],
  mastercard: ["mastercard", "Mastercard", true],
  amex: ["american-express", "AmericanExpress", true],
  discover: ["discover", "Discover", true],
  diners: ["diners-club", "DinersClub", true],
  jcb: ["jcb", "JCB", true],
  unionpay: ["unionpay", "UnionPay", false],
  maestro: ["maestro", "Maestro", true],
  rupay: ["rupay", "RuPay", true],
  cartes_bancaires: ["cartes-bancaires", "CartesBancaires", true],
  interac: ["interac", "Interac", true],
  elo: ["elo", undefined, true],
  mir: ["mir", undefined, true],
  eftpos_au: ["eftpos-au", "EftposAustralia", true],
} satisfies Record<CardBrand, SpecInput>;

function buildSpec(
  brand: CardBrand,
  [libraryType, wireNetwork, hasLuhnCheck]: SpecInput,
): CardBrandSpec {
  const info = creditCardType.getTypeInfo(libraryType);
  return {
    brand,
    ...(wireNetwork === undefined ? {} : { wireNetwork }),
    libraryType,
    panLengths: info.lengths,
    cvcLength: info.code.size,
    gaps: info.gaps,
    luhn: hasLuhnCheck,
  };
}

export const CARD_BRAND_SPECS: Readonly<Record<CardBrand, CardBrandSpec>> = Object.freeze(
  recordFromKeys(
    typedKeys(SPEC_INPUTS),
    typedKeys(SPEC_INPUTS).map((brand): [CardBrand, CardBrandSpec] => [
      brand,
      buildSpec(brand, SPEC_INPUTS[brand]),
    ]),
  ),
);

export function getCardBrandSpec(brand: CardBrand): CardBrandSpec {
  return CARD_BRAND_SPECS[brand];
}

const BRAND_BY_LIBRARY_TYPE = new Map<string, CardBrand>(
  Object.values(CARD_BRAND_SPECS).map((spec) => [spec.libraryType, spec.brand]),
);

export function brandFromLibraryType(libraryType: string): CardBrand | undefined {
  return BRAND_BY_LIBRARY_TYPE.get(libraryType);
}

const normalizeNetworkName = (name: string): string =>
  name.toLowerCase().replaceAll(/[^a-z\d]/g, "");

const BRAND_BY_NETWORK_NAME = new Map<string, CardBrand>(
  Object.values(CARD_BRAND_SPECS).flatMap((spec) => [
    [normalizeNetworkName(spec.brand), spec.brand] as const,
    ...(spec.wireNetwork === undefined
      ? []
      : ([[normalizeNetworkName(spec.wireNetwork), spec.brand]] as const)),
  ]),
);

// Reads the backend's `card_network` (PascalCase) or a card scheme in any case or spacing; undefined for networks without a brand.
export function brandFromNetworkName(name: string): CardBrand | undefined {
  return BRAND_BY_NETWORK_NAME.get(normalizeNetworkName(name));
}
