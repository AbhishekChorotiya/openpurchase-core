// What every wallet's session token reader shares: the roster, the flow an entry leads to, the reasons it can be unavailable and
// how a reader reports one. Nothing here names a wallet's own data.
import * as z from "zod/mini";

import { isOneOf } from "../../../lib/narrow.js";
import type { SdkNextActionWire } from "../../wire/session-tokens.js";
import { type ContractReporter, readEnum } from "../../tolerant.js";

export const ENTRIES_PATH = "session_token[].";

// The wallets of the SDK: the one roster of core. Every other list of wallets (the adapters, the method rows, the public type) is keyed by it or checked against it in `wallet-adapters.roster.test.ts`.
export const SESSION_TOKEN_WALLETS = ["apple_pay", "google_pay", "paypal"] as const;
export type SessionTokenWallet = (typeof SESSION_TOKEN_WALLETS)[number];

// What the button does after the entry: `direct` hands the sheet's token to the confirm (Apple Pay, Google Pay), `order` first
// creates an order (E9, PayPal). The backend names them `confirm` and `post_session_tokens`.
export type SessionTokenFlow = "direct" | "order";
const USABLE_NEXT_ACTIONS = ["confirm", "post_session_tokens"] as const;
type UsableNextAction = (typeof USABLE_NEXT_ACTIONS)[number];
const FLOW_BY_NEXT_ACTION: Readonly<Record<UsableNextAction, SessionTokenFlow>> = {
  confirm: "direct",
  post_session_tokens: "order",
};

// Why a wallet cannot run from this response. All are values, never errors.
export type SessionTokenUnavailableReason =
  // The backend sent `no_session_token_received`, or an Apple Pay entry without a merchant session.
  | "no_session_token"
  // `trustpay` and `payme` drive their own SDK later (`delayed_session_token`).
  | "delayed_session"
  | "eligibility_check"
  | "denied"
  | "third_party_sdk"
  // An entry the backend sent without data the sheet needs.
  | "incomplete"
  | "unsupported_next_action";

export interface SessionTokenEntryBase {
  // The connector the token was created for; the confirm must name it (the token only works there).
  readonly connector: string;
  readonly flow: SessionTokenFlow;
}

export interface UnavailableSessionToken {
  // Absent for `no_session_token_received`, which names no wallet.
  readonly wallet?: SessionTokenWallet;
  readonly connector?: string;
  readonly reason: SessionTokenUnavailableReason;
}

export const sdkNextActionSchema: z.ZodMiniType<SdkNextActionWire> = z.object({
  next_action: z.union([
    z.string(),
    z.object({
      deny: z.object({ message: z.string(), code: z.nullish(z.string()) }),
    }),
  ]),
  should_block_confirm: z.nullish(z.boolean()),
});

export type EntryReading<Entry> =
  | { readonly entry: Entry }
  | { readonly unavailable: UnavailableSessionToken }
  // Malformed: already reported, dropped.
  | undefined;

export const unavailable = (
  wallet: SessionTokenWallet | undefined,
  reason: SessionTokenUnavailableReason,
  connector?: string,
): EntryReading<never> => ({
  unavailable: {
    ...(wallet !== undefined && { wallet }),
    ...(connector !== undefined && { connector }),
    reason,
  },
});

// A usable flow, or the reason there is none. An unknown action is reported, a known one (`eligibility_check`, `deny`) is not.
export function readFlow(
  { next_action: action }: SdkNextActionWire,
  report: ContractReporter,
): SessionTokenFlow | SessionTokenUnavailableReason {
  if (typeof action !== "string") return "denied";
  if (action === "eligibility_check") return "eligibility_check";
  const next = readEnum<UsableNextAction, SessionTokenUnavailableReason>(
    action,
    USABLE_NEXT_ACTIONS,
    {
      location: `${ENTRIES_PATH}sdk_next_action.next_action`,
      fallback: "unsupported_next_action",
      report,
    },
  );
  return isNextAction(next) ? FLOW_BY_NEXT_ACTION[next] : next;
}

const isNextAction = (
  value: UsableNextAction | SessionTokenUnavailableReason,
): value is UsableNextAction => isOneOf(USABLE_NEXT_ACTIONS, value);

export const isFlow = (
  value: SessionTokenFlow | SessionTokenUnavailableReason,
): value is SessionTokenFlow => value === "direct" || value === "order";
