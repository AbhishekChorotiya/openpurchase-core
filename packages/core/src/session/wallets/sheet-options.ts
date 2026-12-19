// What every wallet's sheet shares: the merchant's options, the texts, which contacts it asks for and which environment it runs in.

// The merchant's `collect` option of the express element. There is no phone key: the backend's phone format is not
// verified, so a phone is asked for only where the server's flags or the form need it.
export interface CollectOptions {
  readonly email?: boolean;
  readonly billingAddress?: boolean;
  readonly shippingAddress?: boolean;
}

// Whether the sheet pays at once (`auto`, the authorization callback answers inside the sheet) or closes and leaves the
// token to the merchant's confirm (`manual`).
export type Confirmation = "auto" | "manual";

// Customer-facing texts of the sheet, in the session locale (the controller's catalog).
export interface SheetLabels {
  readonly total: string;
  readonly subtotal: string;
  readonly shipping: string;
  readonly tax: string;
}

// What the sheet collects, from the flags and the form: not what the customer answered.
export interface AskedContacts {
  readonly email: boolean;
  readonly phone: boolean;
  readonly billingAddress: boolean;
  readonly shippingAddress: boolean;
}

export const NO_CONTACTS: AskedContacts = {
  email: false,
  phone: false,
  billingAddress: false,
  shippingAddress: false,
};

export interface BuildInfo {
  readonly build: "production" | "test";
  readonly publishableKey: string;
}

export type WalletEnvironment = "PRODUCTION" | "TEST";

// One rule for every wallet: live only when the build says so and the publishable key is a production one; anything
// else is the test environment (m3 decision 8; owner decision 2026-12-19). Nothing the page or the backend sends picks it.
export function walletEnvironment({ build, publishableKey }: BuildInfo): WalletEnvironment {
  return build === "production" && publishableKey.startsWith("pk_prd_") ? "PRODUCTION" : "TEST";
}
