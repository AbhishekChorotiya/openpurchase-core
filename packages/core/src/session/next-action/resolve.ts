// Pure resolvers: turn a next_action payload into the one step the engine takes (doc 11 §3).
// The registry below must cover every spec `type`, so the resolver needs the wire union itself; no domain type carries it.
// eslint-disable-next-line no-restricted-imports
import { type NextActionTypeWire } from "../../api/wire/payments.js";
import { type PaymentUpdate } from "../../api/readers/payment.js";
import {
  readHiddenIframeInvoke,
  readThreeDsInvoke,
  type ThreeDsMethod,
} from "../../api/readers/three-ds.js";
import { checkBackendUrl, type UrlPolicyOptions, type UrlRejection } from "../../lib/url-policy.js";

export type NextActionPayload = NonNullable<PaymentUpdate["nextAction"]>;

// What the resolvers need besides the URL policy: facts about the payment, not about URLs.
export interface ResolveContext {
  // The merchant's server allows a redirect page to load in a frame (`is_iframe_redirection_enabled`).
  readonly isIframeRedirectionEnabled: boolean;
}

// A 3DS method step whose URL passed the policy.
export interface MethodPlan {
  readonly url: string;
  readonly fieldName: string;
  readonly value: string;
  readonly completion: "message" | "load";
}

export type NextActionPlan =
  | { readonly kind: "navigate"; readonly url: string; readonly target: "page" | "frame" }
  | { readonly kind: "ddc"; readonly url: string; readonly timeoutMs: number }
  | {
      readonly kind: "three_ds";
      // Only checked and compared with the API origin; E6 goes to the fixed endpoint, never here.
      readonly authenticationUrl: string;
      readonly authorizeUrl: string | undefined;
      readonly method: MethodPlan | undefined;
    }
  | { readonly kind: "hidden_iframe"; readonly method: MethodPlan | undefined }
  // Not handled by this SDK version.
  | { readonly kind: "unsupported"; readonly type: string }
  // A known type whose payload is malformed.
  | { readonly kind: "invalid"; readonly type: string }
  // A known type whose URL the policy refused.
  | {
      readonly kind: "rejected";
      readonly type: string;
      readonly context: "redirect_to_url" | "ddc" | "three_ds" | "hidden_iframe";
      readonly reason: UrlRejection;
    };

type Resolver = (
  payload: NextActionPayload,
  options: UrlPolicyOptions,
  context: ResolveContext,
) => NextActionPlan;

const DDC_TIMEOUT_DEFAULT_MS = 10_000;
const DDC_TIMEOUT_MIN_MS = 1000;
const DDC_TIMEOUT_MAX_MS = 15_000;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const unsupported =
  (type: NextActionTypeWire): Resolver =>
  () => ({ kind: "unsupported", type });

type Checked<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: UrlRejection };

const checkedUrl = (raw: string, options: UrlPolicyOptions): Checked<string> => {
  const checked = checkBackendUrl(raw, options);
  return checked.ok ? { ok: true, value: checked.url.href } : checked;
};

const checkedOptionalUrl = (
  raw: string | undefined,
  options: UrlPolicyOptions,
): Checked<string | undefined> =>
  raw === undefined ? { ok: true, value: undefined } : checkedUrl(raw, options);

const rejected = (
  type: string,
  context: Extract<NextActionPlan, { kind: "rejected" }>["context"],
  reason: UrlRejection,
): NextActionPlan => ({ kind: "rejected", type, context, reason });

const redirectToUrl: Resolver = (payload, options, context) => {
  const target = payload["redirect_to_url"];
  if (typeof target !== "string") return { kind: "invalid", type: "redirect_to_url" };
  const checked = checkBackendUrl(target, options);
  return checked.ok
    ? {
        kind: "navigate",
        url: checked.url.href,
        target: context.isIframeRedirectionEnabled ? "frame" : "page",
      }
    : rejected("redirect_to_url", "redirect_to_url", checked.reason);
};

const invokeDdc: Resolver = (payload, options) => {
  const data = payload["ddc_data"];
  if (!isRecord(data) || typeof data["iframe_url"] !== "string") {
    return { kind: "invalid", type: "invoke_ddc" };
  }
  const checked = checkBackendUrl(data["iframe_url"], options);
  if (!checked.ok) {
    return rejected("invoke_ddc", "ddc", checked.reason);
  }
  const requested = data["timeout_ms"];
  const timeoutMs =
    typeof requested === "number" && Number.isFinite(requested) && requested >= 0
      ? Math.min(Math.max(requested, DDC_TIMEOUT_MIN_MS), DDC_TIMEOUT_MAX_MS)
      : DDC_TIMEOUT_DEFAULT_MS;
  return { kind: "ddc", url: checked.url.href, timeoutMs };
};

function toMethodPlan(
  method: ThreeDsMethod | undefined,
  options: UrlPolicyOptions,
): Checked<MethodPlan | undefined> {
  if (method === undefined) return { ok: true, value: undefined };
  const checked = checkedUrl(method.url, options);
  if (!checked.ok) return checked;
  return {
    ok: true,
    value: {
      url: checked.value,
      fieldName: method.fieldName,
      value: method.data,
      completion: method.isMessageCompletion ? "message" : "load",
    },
  };
}

const threeDsInvoke: Resolver = (payload, options) => {
  const invoke = readThreeDsInvoke(payload["three_ds_data"]);
  if (invoke === undefined) return { kind: "invalid", type: "three_ds_invoke" };
  const authentication = checkedUrl(invoke.authenticationUrl, options);
  if (!authentication.ok) return rejected("three_ds_invoke", "three_ds", authentication.reason);
  const authorize = checkedOptionalUrl(invoke.authorizeUrl, options);
  if (!authorize.ok) return rejected("three_ds_invoke", "three_ds", authorize.reason);
  const method = toMethodPlan(invoke.method, options);
  if (!method.ok) return rejected("three_ds_invoke", "three_ds", method.reason);
  return {
    kind: "three_ds",
    authenticationUrl: authentication.value,
    authorizeUrl: authorize.value,
    method: method.value,
  };
};

const invokeHiddenIframe: Resolver = (payload, options) => {
  const invoke = readHiddenIframeInvoke(payload["iframe_data"]);
  if (invoke === undefined) return { kind: "invalid", type: "invoke_hidden_iframe" };
  const method = toMethodPlan(invoke.method, options);
  return method.ok
    ? { kind: "hidden_iframe", method: method.value }
    : rejected("invoke_hidden_iframe", "hidden_iframe", method.reason);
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
  three_ds_invoke: threeDsInvoke,
  invoke_sdk_client: unsupported("invoke_sdk_client"),
  collect_otp: unsupported("collect_otp"),
  invoke_hidden_iframe: invokeHiddenIframe,
} satisfies Record<NextActionTypeWire, Resolver>;

export function resolveNextAction(
  payload: NextActionPayload | undefined,
  options: UrlPolicyOptions,
  context: ResolveContext,
): NextActionPlan {
  if (payload === undefined) return { kind: "unsupported", type: "unknown" };
  if (!Object.hasOwn(RESOLVERS, payload.type)) return { kind: "unsupported", type: payload.type };
  return RESOLVERS[payload.type as NextActionTypeWire](payload, options, context);
}

// Two plans with the same identity are the same step. A frame navigation never equals a page navigation.
// SECURITY: includes the 3DS method data; keep it in memory only, never log it.
export function planIdentity(plan: NextActionPlan): string | undefined {
  switch (plan.kind) {
    case "navigate": {
      return `navigate:${plan.target}:${plan.url}`;
    }
    case "ddc": {
      return `ddc:${plan.url}`;
    }
    case "three_ds": {
      return `three_ds:${plan.authenticationUrl}:${plan.method?.value ?? ""}`;
    }
    case "hidden_iframe": {
      return `hidden_iframe:${plan.method?.url ?? ""}:${plan.method?.value ?? ""}`;
    }
    default: {
      return undefined;
    }
  }
}
