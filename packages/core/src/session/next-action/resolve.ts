// Pure resolvers: turn a read next action into the one step the engine takes (doc 11 §3).
import type { NextAction } from "../../api/readers/next-action.js";
import type { ThreeDsMethod } from "../../api/readers/three-ds.js";
import { checkBackendUrl, type UrlPolicyOptions, type UrlRejection } from "../../lib/url-policy.js";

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

export interface NavigatePlan {
  readonly kind: "navigate";
  // The backend's name of the step, for telemetry.
  readonly type: "redirect_to_url" | "redirect_inside_popup";
  readonly url: string;
  readonly target: "page" | "frame";
}

export type NextActionPlan =
  | NavigatePlan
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
      readonly context:
        "redirect_to_url" | "redirect_inside_popup" | "ddc" | "three_ds" | "hidden_iframe";
      readonly reason: UrlRejection;
    };

const DDC_TIMEOUT_DEFAULT_MS = 10_000;
const DDC_TIMEOUT_MIN_MS = 1000;
const DDC_TIMEOUT_MAX_MS = 15_000;

// The telemetry name of a handled step (the catalog's `openpurchase.next_action.type`); a step the SDK does not handle keeps the backend's label.
export function nextActionLabel(action: NextAction): string {
  switch (action.kind) {
    case "redirect": {
      return "redirect_to_url";
    }
    case "framedRedirect": {
      return "redirect_inside_popup";
    }
    case "deviceDataCollection": {
      return "invoke_ddc";
    }
    case "threeDs": {
      return "three_ds_invoke";
    }
    case "hiddenIframe": {
      return "invoke_hidden_iframe";
    }
    case "unsupported":
    case "invalid": {
      return action.type;
    }
  }
}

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
  action: NextAction,
  context: Extract<NextActionPlan, { kind: "rejected" }>["context"],
  reason: UrlRejection,
): NextActionPlan => ({ kind: "rejected", type: nextActionLabel(action), context, reason });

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

function resolveThreeDs(
  action: Extract<NextAction, { kind: "threeDs" }>,
  options: UrlPolicyOptions,
): NextActionPlan {
  const { invoke } = action;
  const authentication = checkedUrl(invoke.authenticationUrl, options);
  if (!authentication.ok) return rejected(action, "three_ds", authentication.reason);
  const authorize = checkedOptionalUrl(invoke.authorizeUrl, options);
  if (!authorize.ok) return rejected(action, "three_ds", authorize.reason);
  const method = toMethodPlan(invoke.method, options);
  if (!method.ok) return rejected(action, "three_ds", method.reason);
  return {
    kind: "three_ds",
    authenticationUrl: authentication.value,
    authorizeUrl: authorize.value,
    method: method.value,
  };
}

function resolveHiddenIframe(
  action: Extract<NextAction, { kind: "hiddenIframe" }>,
  options: UrlPolicyOptions,
): NextActionPlan {
  const method = toMethodPlan(action.invoke.method, options);
  return method.ok
    ? { kind: "hidden_iframe", method: method.value }
    : rejected(action, "hidden_iframe", method.reason);
}

export function resolveNextAction(
  action: NextAction | undefined,
  options: UrlPolicyOptions,
  context: ResolveContext,
): NextActionPlan {
  if (action === undefined) return { kind: "unsupported", type: "unknown" };
  switch (action.kind) {
    case "redirect": {
      const checked = checkedUrl(action.url, options);
      return checked.ok
        ? {
            kind: "navigate",
            type: "redirect_to_url",
            url: checked.value,
            target: context.isIframeRedirectionEnabled ? "frame" : "page",
          }
        : rejected(action, "redirect_to_url", checked.reason);
    }
    case "framedRedirect": {
      const checked = checkedUrl(action.url, options);
      return checked.ok
        ? {
            kind: "navigate",
            type: "redirect_inside_popup",
            url: checked.value,
            target: "frame",
          }
        : rejected(action, "redirect_inside_popup", checked.reason);
    }
    case "deviceDataCollection": {
      const checked = checkBackendUrl(action.iframeUrl, options);
      if (!checked.ok) return rejected(action, "ddc", checked.reason);
      const timeoutMs =
        action.timeoutMs === undefined
          ? DDC_TIMEOUT_DEFAULT_MS
          : Math.min(Math.max(action.timeoutMs, DDC_TIMEOUT_MIN_MS), DDC_TIMEOUT_MAX_MS);
      return { kind: "ddc", url: checked.url.href, timeoutMs };
    }
    case "threeDs": {
      return resolveThreeDs(action, options);
    }
    case "hiddenIframe": {
      return resolveHiddenIframe(action, options);
    }
    case "unsupported": {
      return { kind: "unsupported", type: action.type };
    }
    case "invalid": {
      return { kind: "invalid", type: action.type };
    }
  }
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
