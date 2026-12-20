// Error code unions and their categories.
/** Category of a `OpError`. */
export type OpErrorType =
  | "validation_error"
  | "card_error"
  | "payment_error"
  | "authentication_error"
  | "session_error"
  | "api_error"
  | "network_error"
  | "wallet_error";

/**
 * Stable code of an expected failure. A failed payment is `card_declined` for a card and `payment_failed` for every
 * other method (a wallet, a redirect, a bank method); the backend's `declineCode` and message travel in both.
 */
export type OpErrorCode =
  | "card_number_incomplete"
  | "card_number_invalid"
  | "card_brand_unsupported"
  | "expiry_incomplete"
  | "expiry_invalid"
  | "expiry_in_past"
  | "cvc_incomplete"
  | "cvc_invalid"
  | "cvc_required"
  | "field_required"
  | "field_invalid"
  | "card_declined"
  | "payment_failed"
  | "payment_method_unavailable"
  | "next_action_unsupported"
  | "next_action_not_pending"
  | "authentication_failed"
  | "authentication_cancelled"
  | "session_expired"
  | "session_completed"
  | "wallet_unavailable"
  | "wallet_denied"
  | "wallet_cancelled"
  | "wallet_amount_mismatch"
  | "wallet_setup_failed"
  | "wallet_requires_button"
  | "network_timeout"
  | "network_offline"
  | "api_unexpected_response"
  | "payment_outcome_unknown"
  | "next_action_loop_exceeded"
  | "internal_error";

export const OP_ERROR_TYPES: Readonly<Record<OpErrorCode, OpErrorType>> = {
  card_number_incomplete: "validation_error",
  card_number_invalid: "validation_error",
  card_brand_unsupported: "validation_error",
  expiry_incomplete: "validation_error",
  expiry_invalid: "validation_error",
  expiry_in_past: "validation_error",
  cvc_incomplete: "validation_error",
  cvc_invalid: "validation_error",
  cvc_required: "validation_error",
  field_required: "validation_error",
  field_invalid: "validation_error",
  card_declined: "card_error",
  payment_failed: "payment_error",
  payment_method_unavailable: "payment_error",
  next_action_unsupported: "payment_error",
  next_action_not_pending: "payment_error",
  authentication_failed: "authentication_error",
  authentication_cancelled: "authentication_error",
  session_expired: "session_error",
  session_completed: "session_error",
  wallet_unavailable: "wallet_error",
  wallet_denied: "wallet_error",
  wallet_cancelled: "wallet_error",
  wallet_amount_mismatch: "wallet_error",
  wallet_setup_failed: "wallet_error",
  wallet_requires_button: "wallet_error",
  network_timeout: "network_error",
  network_offline: "network_error",
  api_unexpected_response: "api_error",
  payment_outcome_unknown: "api_error",
  next_action_loop_exceeded: "api_error",
  internal_error: "api_error",
};

/** Codes of `IntegrationError`: mistakes in the merchant's integration. */
export type IntegrationErrorCode =
  | "invalid_publishable_key"
  | "insecure_context"
  | "invalid_option"
  | "invalid_credential"
  | "credential_key_mismatch"
  | "mount_target_not_found"
  | "element_conflict"
  | "element_destroyed"
  | "session_destroyed"
  | "flow_in_progress"
  | "return_url_required"
  | "return_url_invalid"
  | "unknown_payment_method"
  | "required_field_missing"
  | "server_field_missing"
  | "wallet_activation_lost"
  | "profile_id_required"
  | "browser_unsupported";
