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

export function selectEntry(tokens: SessionTokens, wallet: SupportedWallet): EntrySelection {
  const candidates = tokens.entries.filter(
    (entry) => entry.wallet === wallet && entry.nextAction === "confirm" && entry.connector !== "",
  );
  const [entry] = candidates;
  if (entry !== undefined) return { entry, candidates: candidates.length };
  return { reason: tokens.unavailable.find((one) => one.wallet === wallet)?.reason ?? "no_entry" };
}
