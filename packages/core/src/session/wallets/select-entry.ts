// Picks the E3 entry a wallet runs with. Deterministic: the reader sorts entries by connector name, and the choice is
// the first usable one, so the same response always gives the same connector. There is no fail-over to a second one.
import type {
  SessionTokenEntry,
  SessionTokens,
  SessionTokenUnavailableReason,
} from "../../api/readers/session-tokens.js";
import type { SupportedWallet } from "./wallet-adapters.js";

export type EntrySelection =
  | { readonly entry: SessionTokenEntry; readonly candidates: number }
  | { readonly reason: SessionTokenUnavailableReason | "no_entry" };

// `action` is the next action the wallet's adapter runs from; an entry with another one is not a candidate.
export function selectEntry(
  tokens: SessionTokens,
  wallet: SupportedWallet,
  action: SessionTokenEntry["nextAction"],
): EntrySelection {
  const candidates = tokens.entries.filter(
    (entry) => entry.wallet === wallet && entry.nextAction === action && entry.connector !== "",
  );
  const [entry] = candidates;
  if (entry !== undefined) return { entry, candidates: candidates.length };
  return { reason: tokens.unavailable.find((one) => one.wallet === wallet)?.reason ?? "no_entry" };
}
