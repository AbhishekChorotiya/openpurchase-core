// Every telemetry event name and its attribute shape, plus severity levels.
export type TelemetrySeverity = "DEBUG" | "INFO" | "WARN" | "ERROR";

export type TelemetrySeverityNumber = 5 | 9 | 13 | 17;

export const SEVERITY_NUMBERS: Readonly<Record<TelemetrySeverity, TelemetrySeverityNumber>> = {
  DEBUG: 5,
  INFO: 9,
  WARN: 13,
  ERROR: 17,
};

type TelemetryElementType =
  | "payment"
  | "expressCheckout"
  | "card"
  | "cardNumber"
  | "cardExpiry"
  | "cardCvc"
  | "cardholderName"
  | "address";

interface WalletAttributes {
  "openpurchase.wallet.type": string;
}

interface FormsIdAttributes {
  id: string;
}

// SECURITY: attribute values are enum-like strings, counts or durations, never data.
export interface TelemetryCatalog {
  "sdk.initialized": { "openpurchase.options.keys": string[] };
  "session.state.changed": {
    "openpurchase.session.from": string;
    "openpurchase.session.to": string;
  };
  "session.expired": { reason: "timer" | "backend" };
  "session.ready": {
    "openpurchase.payment_method.count": number;
    "openpurchase.saved_method.count": number;
    duration_ms: number;
  };
  "element.mounted": { "openpurchase.element.type": TelemetryElementType };
  "element.ready": { "openpurchase.element.type": TelemetryElementType; duration_ms: number };
  "element.load_failed": {
    "openpurchase.element.type": TelemetryElementType;
    "error.type": string;
  };
  "frame.handshake_failed": { "openpurchase.runtime": string; reason: string };
  "http.client.request": {
    "http.request.method": string;
    // route template, e.g. /payments/{payment_id}/confirm — never the concrete URL
    "url.template": string;
    "http.response.status_code"?: number;
    duration_ms: number;
    "error.type"?: string;
    "openpurchase.backend.code"?: string;
  };
  "user.payment_method.selected": {
    "openpurchase.payment_method.type": string;
    source: "list" | "saved" | "wallet";
  };
  "user.form.first_interaction": { "openpurchase.element.type": TelemetryElementType };
  "payment.confirm.started": {
    "openpurchase.payment_method.type": string;
    trigger: "merchant" | "wallet" | "headless" | "next_action";
  };
  // SECURITY: a public method type and a flag; the selection key is never logged.
  "payment.confirm.selection_stale": {
    "openpurchase.payment_method.type": string;
    saved: boolean;
  };
  // SECURITY: counts and the layout enum only; never the option values (method names, default values).
  "payment_element.created": {
    layout: string;
    include_count: number;
    exclude_count: number;
    order_count: number;
  };
  // The listed methods the SDK cannot confirm and so does not show.
  "payment_element.method_unsupported": { count: number };
  "payment.flow.transition": { from: string; to: string };
  "payment.confirm.completed": {
    "openpurchase.payment.status": string;
    duration_ms: number;
    "openpurchase.next_actions": string[];
  };
  "payment.confirm.failed": { "error.type": string; duration_ms: number };
  "next_action.received": { "openpurchase.next_action.type": string };
  "next_action.presented": {
    "openpurchase.next_action.type": string;
    presenter: "overlay" | "merchant" | "native" | "navigation";
  };
  "next_action.completed": {
    "openpurchase.next_action.type": string;
    outcome: string;
    duration_ms: number;
  };
  "next_action.unsupported": { "openpurchase.next_action.type": string };
  "three_ds.method.completed": { indicator: "Y" | "N" | "U"; duration_ms: number };
  "three_ds.authentication.completed": { trans_status: string; challenged: boolean };
  "three_ds.challenge.completed": { duration_ms: number };
  "overlay.shown": { view_type: "three_ds_challenge" | "redirect" };
  "overlay.dismissed": { reason: "close" | "escape" };
  "poll.completed": { kind: string; attempts: number; outcome: string };
  "wallet.availability": {
    "openpurchase.wallet.type": string;
    available: boolean;
    reason?: string;
  };
  // SECURITY: counts only; never a connector name. `call_count` is the E3 calls this session made, for their cost.
  "wallet.session_tokens.requested": { wallet_count: number; call_count: number };
  "wallet.entry.selected": { "openpurchase.wallet.type": string; candidates: number };
  // The merchant validation a wallet's sheet asks for when it opens (Apple Pay): an outcome only, never the session.
  "wallet.merchant_session": { "openpurchase.wallet.type": string; outcome: "ok" | "failed" };
  // The order a wallet button asked for (PayPal): `ok` or the refusal's error code; never the order id.
  "wallet.order": { "openpurchase.wallet.type": string; outcome: string };
  "wallet.sheet.opened": WalletAttributes;
  "wallet.sheet.cancelled": WalletAttributes;
  "wallet.sheet.authorized": WalletAttributes;
  "wallet.script.load_failed": WalletAttributes;
  // A manual-confirmation authorization waits for the merchant's confirm; counts and a duration only.
  "wallet.hold.started": WalletAttributes;
  "wallet.hold.resumed": WalletAttributes & { duration_ms: number };
  "wallet.hold.expired": WalletAttributes;
  "forms.schema_compiled": {
    "openpurchase.payment_method.type": string;
    field_count: number;
    duration_ms: number;
    sources: string[];
  };
  // SECURITY: counts and an enum only; never a connector name, id or condition value from the config.
  "forms.config_loaded": {
    "openpurchase.sdk_config.context_count": number;
    "openpurchase.sdk_config.connector_count": number;
    "openpurchase.sdk_config.vaulting_action": string;
    duration_ms: number;
  };
  "forms.config_unavailable": { "error.type": string };
  // SECURITY: the exception type only; never its message.
  "forms.compile_failed": { "exception.type": string };
  // SECURITY: counts and a flag only.
  "forms.required_unmet": { count: number; enforced: boolean; saved?: boolean };
  // Writes a confirm left out of its body, by reason (counts only; no values, no field ids).
  "forms.writes_dropped": { policy: number; outsideMethod: number; blank: number; clash: number };
  // SECURITY: counts and flags only; never a field id, value or country.
  "forms.api_called": {
    method: string;
    field_count: number;
    error_count: number;
    is_complete: boolean;
    is_country_override_ignored: boolean;
  };
  "forms.cac_diagnostics": {
    unsupported_conditions: number;
    non_regular_dimensions: number;
    options_conflicts: number;
    dropped_countries: number;
    dropped_regexes: number;
    rejected_targets: number;
  };
  // v2 `required_fields` rows the form source could not map (ADR-068); a count, never the paths.
  "forms.v2_rows_dropped": { count: number };
  "forms.rule_unknown": FormsIdAttributes;
  "forms.kind_unknown": FormsIdAttributes;
  "forms.target_rejected": FormsIdAttributes;
  // SECURITY: never the field value.
  "forms.field_error_shown": { "openpurchase.field.id": string; "error.type": string };
  "navigation.redirect": { reason: string };
  "security.message_rejected": { channel: string; type: string; reason: string };
  "security.host_origin_mismatch": { "openpurchase.runtime": string };
  // SECURITY: never the URL itself.
  "security.url_rejected": { context: string; reason: string };
  "integration.option_invalid": { option: string; reason: string };
  "integration.deprecated_used": { api: string };
  "workaround.applied": { name: string };
  // SECURITY: enum values only, never data.
  "contract.unknown_value": { location: string; value: string };
  "contract.schema_mismatch": { endpoint: string; path: string };
  "telemetry.dropped": { counts: Record<string, number> };
  exception: {
    "exception.type": string;
    "exception.message_hash"?: string;
    "exception.stacktrace_top"?: string;
  };
}

export type TelemetryEventName = keyof TelemetryCatalog;
