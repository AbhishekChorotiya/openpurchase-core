// Test rows of the v2 form source. The card entries are the `required_field` paths of real tables of the backend's
// `config/payment_required_fields_v2.toml` (not recorded from a response: no v2 recording exists); the last three are the
// odd rows that file also holds (a bare `email`, shipping, a typo path).
import type { V2FormEntry } from "./provider.js";

const CARD = [
  "payment_method_data.card.card_number",
  "payment_method_data.card.card_exp_month",
  "payment_method_data.card.card_exp_year",
  "payment_method_data.card.card_cvc",
] as const;
const NAMES = [
  "payment_method_data.billing.address.first_name",
  "payment_method_data.billing.address.last_name",
] as const;
const ADDRESS = [
  "payment_method_data.billing.address.line1",
  "payment_method_data.billing.address.city",
  "payment_method_data.billing.address.state",
  "payment_method_data.billing.address.zip",
  "payment_method_data.billing.address.country",
] as const;

const entry = (subtype: string, paths: readonly string[]): V2FormEntry => ({
  paymentMethod: "card",
  subtype,
  paths,
});

/** `Card.Debit.fields.Aci`: card and holder name. */
export const ACI_DEBIT = entry("debit", [...CARD, ...NAMES]);
/** `Card.Debit.fields.Authorizedotnet`: card, bare `email` and holder name. */
export const AUTHORIZEDOTNET_DEBIT = entry("debit", [...CARD, "email", ...NAMES]);
/** `Card.Debit.fields.Bankofamerica`: card, bare `email`, holder name and the full billing address. */
export const BANKOFAMERICA_DEBIT = entry("debit", [...CARD, "email", ...NAMES, ...ADDRESS]);
/** `Card.Credit.fields.Stripe`: the card only. */
export const STRIPE_CREDIT = entry("credit", [...CARD]);
/** A credit entry that wants the holder name, to tell credit from debit. */
export const ACI_CREDIT = entry("credit", [...CARD, ...NAMES]);

/** Rows no card form can carry, as the config really has them. */
export const ODD_ROWS = [
  "shipping.address.line1",
  "ppayment_method_data.bank_debit.becs_bank_debit.account_number",
  "payment_method_data.upi.vpa_id",
] as const;
