// Wire-to-domain reader for E3 (wallet session tokens). Entries are read one by one, tagged by `wallet_name`: a malformed or
// unknown entry is reported and dropped and never poisons the others. An entry leaves this module as an SDK type (camelCase, the
// SDK's own values): nothing after it reads a backend key or a backend string, and an entry the sheet cannot run from is
// `unavailable` here, not later. Each wallet's own reading is in its file; this one is the envelope and the table that picks.
import * as z from "zod/mini";

import { isOneOf } from "../../../lib/narrow.js";
import type { PaymentsSessionResponseWire } from "../../wire/session-tokens.js";
import { type ContractReporter, reportSchemaMismatch } from "../../tolerant.js";
import { type ApplePaySessionTokenEntry, readApplePay } from "./apple-pay.js";
import { type GooglePaySessionTokenEntry, readGooglePay } from "./google-pay.js";
import { type PaypalSessionTokenEntry, readPaypal } from "./paypal.js";
import {
  ENTRIES_PATH,
  type EntryReading,
  SESSION_TOKEN_WALLETS,
  type SessionTokenWallet,
  unavailable,
  type UnavailableSessionToken,
} from "./session-token-entry.js";

// A profile has a handful of connectors; the cap bounds a hostile or broken response.
export const MAX_SESSION_TOKEN_ENTRIES = 32;

// Wallet names the backend defines but this SDK does not support: dropped without a report, since they are not drift.
const KNOWN_UNSUPPORTED_WALLETS: readonly string[] = [
  "samsung_pay",
  "klarna",
  "open_banking",
  "paze",
  "click_to_pay",
  "amazon_pay",
];

export type SessionTokenEntry =
  ApplePaySessionTokenEntry | GooglePaySessionTokenEntry | PaypalSessionTokenEntry;

export interface SessionTokens {
  // One entry per (wallet, connector), sorted by connector name then wallet so the choice never depends on response order.
  readonly entries: readonly SessionTokenEntry[];
  readonly unavailable: readonly UnavailableSessionToken[];
}

// Also exported into contract-manifest.json. The entries are read one by one, so only the array is checked here.
export const sessionTokensSchema: z.ZodMiniType<PaymentsSessionResponseWire> = z.object({
  payment_id: z.string(),
  session_token: z.array(z.unknown()),
});

const tagSchema = z.object({ wallet_name: z.string() });

const WALLET_READERS: Readonly<
  Record<
    SessionTokenWallet,
    (raw: unknown, report: ContractReporter) => EntryReading<SessionTokenEntry>
  >
> = { apple_pay: readApplePay, google_pay: readGooglePay, paypal: readPaypal };

const isWallet = (name: string): name is SessionTokenWallet => isOneOf(SESSION_TOKEN_WALLETS, name);

function readEntry(raw: unknown, report: ContractReporter): EntryReading<SessionTokenEntry> {
  const tag = tagSchema.safeParse(raw);
  if (!tag.success) {
    reportSchemaMismatch(report, "sessionTokens", tag.error, ENTRIES_PATH);
    return undefined;
  }
  const name = tag.data.wallet_name;
  if (name === "no_session_token_received") return unavailable(undefined, "no_session_token");
  if (!isWallet(name)) {
    if (KNOWN_UNSUPPORTED_WALLETS.includes(name)) return undefined;
    // SECURITY: the value is the backend's wallet identifier, never customer data, so it is safe to report as is.
    report({ kind: "unknown_value", location: `${ENTRIES_PATH}wallet_name`, value: name });
    return undefined;
  }
  return WALLET_READERS[name](raw, report);
}

const compareText = (left: string | undefined, right: string | undefined): number => {
  const [a, b] = [left ?? "", right ?? ""];
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

// Returns undefined (and reports) when the response has no usable envelope.
export function readSessionTokens(
  body: unknown,
  report: ContractReporter,
): SessionTokens | undefined {
  const parsed = sessionTokensSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error);
    return undefined;
  }
  const entries: SessionTokenEntry[] = [];
  const unavailableEntries: UnavailableSessionToken[] = [];
  for (const raw of parsed.data.session_token.slice(0, MAX_SESSION_TOKEN_ENTRIES)) {
    const reading = readEntry(raw, report);
    if (reading === undefined) continue;
    if ("entry" in reading) entries.push(reading.entry);
    else unavailableEntries.push(reading.unavailable);
  }
  return {
    entries: entries.sort(
      (a, b) => compareText(a.connector, b.connector) || compareText(a.wallet, b.wallet),
    ),
    unavailable: unavailableEntries.sort(
      (a, b) =>
        compareText(a.connector, b.connector) ||
        compareText(a.wallet, b.wallet) ||
        compareText(a.reason, b.reason),
    ),
  };
}
