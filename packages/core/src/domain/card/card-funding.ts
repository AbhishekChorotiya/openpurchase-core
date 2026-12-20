// What a saved card is funded as (doc 10 §E4: the confirm request of a saved card names it).

/** The funding the backend reports for a saved card; any other value is read as none. */
export const CARD_FUNDING = ["credit", "debit"] as const;

export type CardFunding = (typeof CARD_FUNDING)[number];
