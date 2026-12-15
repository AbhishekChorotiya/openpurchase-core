// Picks the E3 entry a wallet runs with. Deterministic: the reader sorts entries by connector name, and the choice is
// the first usable one, so the same response always gives the same connector. There is no fail-over to a second one.
import type {
  GooglePaySessionTokenEntry,
  SessionTokens,
  SessionTokenUnavailableReason,
} from "../../api/readers/session-tokens.js";

// The wallets this SDK has a sheet runtime for.
export type SupportedWallet = "google_pay";

export const isSupportedWallet = (wallet: string): wallet is SupportedWallet =>
  wallet === "google_pay";

export type EntrySelection =
  | { readonly entry: GooglePaySessionTokenEntry; readonly candidates: number }
  | { readonly reason: SessionTokenUnavailableReason | "no_entry" };

export function selectEntry(tokens: SessionTokens, wallet: SupportedWallet): EntrySelection {
  const candidates = tokens.entries.filter(
    (entry): entry is GooglePaySessionTokenEntry =>
      entry.wallet === wallet && entry.nextAction === "confirm" && entry.connector !== "",
  );
  const [entry] = candidates;
  if (entry !== undefined) return { entry, candidates: candidates.length };
  return { reason: tokens.unavailable.find((one) => one.wallet === wallet)?.reason ?? "no_entry" };
}
