// Pure resolvers: turn a next_action payload into the one step the engine takes (doc 11 §3).
import type { NextActionTypeWire, PaymentUpdate } from "../../api/index.js";
import { checkBackendUrl, type UrlPolicyOptions, type UrlRejection } from "../../lib/index.js";

export type NextActionPayload = NonNullable<PaymentUpdate["nextAction"]>;

export type NextActionPlan =
  | { readonly kind: "navigate"; readonly url: string }
  | { readonly kind: "ddc"; readonly url: string; readonly timeoutMs: number }
  // Not handled by this SDK version.
  | { readonly kind: "unsupported"; readonly type: string }
  // A known type whose payload is malformed.
  | { readonly kind: "invalid"; readonly type: string }
  // A known type whose URL the policy refused.
  | {
      readonly kind: "rejected";
      readonly type: string;
      readonly context: "redirect_to_url" | "ddc";
      readonly reason: UrlRejection;
    };

type Resolver = (payload: NextActionPayload, options: UrlPolicyOptions) => NextActionPlan;

const DDC_TIMEOUT_DEFAULT_MS = 10_000;
const DDC_TIMEOUT_MIN_MS = 1000;
const DDC_TIMEOUT_MAX_MS = 15_000;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const unsupported =
  (type: NextActionTypeWire): Resolver =>
  () => ({ kind: "unsupported", type });

const redirectToUrl: Resolver = (payload, options) => {
  const target = payload["redirect_to_url"];
  if (typeof target !== "string") return { kind: "invalid", type: "redirect_to_url" };
  const checked = checkBackendUrl(target, options);
  return checked.ok
    ? { kind: "navigate", url: checked.url.href }
    : {
        kind: "rejected",
        type: "redirect_to_url",
        context: "redirect_to_url",
        reason: checked.reason,
      };
};

const invokeDdc: Resolver = (payload, options) => {
  const data = payload["ddc_data"];
  if (!isRecord(data) || typeof data["iframe_url"] !== "string") {
    return { kind: "invalid", type: "invoke_ddc" };
  }
  const checked = checkBackendUrl(data["iframe_url"], options);
  if (!checked.ok) {
    return { kind: "rejected", type: "invoke_ddc", context: "ddc", reason: checked.reason };
  }
  const requested = data["timeout_ms"];
  const timeoutMs =
    typeof requested === "number" && Number.isFinite(requested) && requested >= 0
      ? Math.min(Math.max(requested, DDC_TIMEOUT_MIN_MS), DDC_TIMEOUT_MAX_MS)
      : DDC_TIMEOUT_DEFAULT_MS;
  return { kind: "ddc", url: checked.url.href, timeoutMs };
};

// `satisfies` makes a type added to the wire union fail the build until it is listed here.
const RESOLVERS = {
  redirect_to_url: redirectToUrl,
  invoke_ddc: invokeDdc,
  redirect_inside_popup: unsupported("redirect_inside_popup"),
  display_bank_transfer_information: unsupported("display_bank_transfer_information"),
  third_party_sdk_session_token: unsupported("third_party_sdk_session_token"),
  qr_code_information: unsupported("qr_code_information"),
  fetch_qr_code_information: unsupported("fetch_qr_code_information"),
  invoke_upi_intent_sdk: unsupported("invoke_upi_intent_sdk"),
  invoke_upi_qr_flow: unsupported("invoke_upi_qr_flow"),
  display_voucher_information: unsupported("display_voucher_information"),
  wait_screen_information: unsupported("wait_screen_information"),
  three_ds_invoke: unsupported("three_ds_invoke"),
  invoke_sdk_client: unsupported("invoke_sdk_client"),
  collect_otp: unsupported("collect_otp"),
  invoke_hidden_iframe: unsupported("invoke_hidden_iframe"),
} satisfies Record<NextActionTypeWire, Resolver>;

export function resolveNextAction(
  payload: NextActionPayload | undefined,
  options: UrlPolicyOptions,
): NextActionPlan {
  if (payload === undefined) return { kind: "unsupported", type: "unknown" };
  if (!Object.hasOwn(RESOLVERS, payload.type)) return { kind: "unsupported", type: payload.type };
  return RESOLVERS[payload.type as NextActionTypeWire](payload, options);
}
