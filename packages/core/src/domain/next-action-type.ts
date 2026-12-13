// The next_action `type` values the session resolves; the api reader checks this list against the wire union.
export type NextActionType =
  | "redirect_to_url"
  | "redirect_inside_popup"
  | "display_bank_transfer_information"
  | "third_party_sdk_session_token"
  | "qr_code_information"
  | "fetch_qr_code_information"
  | "invoke_upi_intent_sdk"
  | "invoke_upi_qr_flow"
  | "display_voucher_information"
  | "wait_screen_information"
  | "three_ds_invoke"
  | "invoke_sdk_client"
  | "collect_otp"
  | "invoke_hidden_iframe"
  | "invoke_ddc";
