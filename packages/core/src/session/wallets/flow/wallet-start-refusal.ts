// How a wallet answers a start the gate refused: one table for the authorization and the order, so they never differ.
import type { OpErrorCode } from "../../../errors/codes.js";
import type { StartRefusal } from "../../state/start-gate.js";

export function walletStartError(refusal: StartRefusal): {
  readonly code: OpErrorCode;
  readonly isRetryable: boolean;
} {
  switch (refusal) {
    case "destroyed":
      return { code: "wallet_unavailable", isRetryable: false };
    case "expired":
      return { code: "session_expired", isRetryable: false };
    case "completed":
      return { code: "session_completed", isRetryable: false };
    case "busy":
    case "refreshing":
    case "sheet":
      return { code: "wallet_unavailable", isRetryable: true };
  }
}
