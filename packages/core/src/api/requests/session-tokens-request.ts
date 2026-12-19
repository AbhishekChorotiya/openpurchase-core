// Bodies of the wallet calls: E3 (session tokens) and E9 (post session tokens). `client_secret` is added by the API client.
import type {
  PaymentsPostSessionTokensRequestWire,
  PaymentsSessionRequestWire,
} from "../wire/session-tokens.js";
import type { SessionTokenWallet } from "../readers/session-tokens/session-token-entry.js";

// An empty `wallets` asks for every wallet the profile has.
export const buildSessionTokensRequest = (
  paymentId: string,
  wallets: readonly SessionTokenWallet[],
): PaymentsSessionRequestWire => ({ payment_id: paymentId, wallets });

export const buildPostSessionTokensRequest = (
  wallet: SessionTokenWallet,
): PaymentsPostSessionTokensRequestWire => ({
  payment_method_type: wallet,
  payment_method: "wallet",
});
