// Reader for the payment response's `next_action`: the backend's tagged payload becomes the SDK's own union.
import * as z from "zod/mini";

import type { PaymentsResponseWire } from "../wire/payments.js";
import {
  readHiddenIframeInvoke,
  readThreeDsInvoke,
  type HiddenIframeInvoke,
  type ThreeDsInvoke,
} from "./three-ds.js";

// SECURITY: every URL is the backend's and not yet checked; the session resolver applies the URL policy.
export type NextAction =
  | { readonly kind: "redirect"; readonly url: string }
  // The same redirect for a payment with `is_iframe_redirection_enabled`: the page is meant for a frame. The backend
  // names it `redirect_inside_popup`; its page reports to the parent window, as in a frame.
  | { readonly kind: "framedRedirect"; readonly url: string }
  // Device data collection: a hidden frame the backend's page reports from.
  | {
      readonly kind: "deviceDataCollection";
      readonly iframeUrl: string;
      // What the backend asked for; absent when it sent nothing usable. The session clamps it.
      readonly timeoutMs?: number;
    }
  | { readonly kind: "threeDs"; readonly invoke: ThreeDsInvoke }
  | { readonly kind: "hiddenIframe"; readonly invoke: HiddenIframeInvoke }
  // A step this SDK version does not handle. `type` is the backend's own label, kept for telemetry only.
  | { readonly kind: "unsupported"; readonly type: string }
  // A step the SDK handles whose payload is malformed. `type` as above.
  | { readonly kind: "invalid"; readonly type: string };

const redirectSchema = z.looseObject({ redirect_to_url: z.string() });

// `redirect_response_url` is not read: after the page closes, a force-synced retrieve asks the connector instead.
const framedRedirectSchema = z.looseObject({ popup_url: z.string() });

const deviceDataSchema = z.looseObject({
  ddc_data: z.looseObject({
    iframe_url: z.string(),
    // A malformed timeout is left out, not an error.
    timeout_ms: z.catch(z.optional(z.number().check(z.nonnegative())), undefined),
  }),
});

type NextActionWire = NonNullable<PaymentsResponseWire["next_action"]>;

/** Reads the backend's `next_action`; a type this version does not know is `unsupported`, a bad payload `invalid`. */
export function readNextAction(wire: NextActionWire): NextAction {
  const { type } = wire;
  switch (type) {
    case "redirect_to_url": {
      const parsed = redirectSchema.safeParse(wire);
      return parsed.success
        ? { kind: "redirect", url: parsed.data.redirect_to_url }
        : { kind: "invalid", type };
    }
    case "redirect_inside_popup": {
      const parsed = framedRedirectSchema.safeParse(wire);
      return parsed.success
        ? { kind: "framedRedirect", url: parsed.data.popup_url }
        : { kind: "invalid", type };
    }
    case "invoke_ddc": {
      const parsed = deviceDataSchema.safeParse(wire);
      if (!parsed.success) return { kind: "invalid", type };
      const { iframe_url: iframeUrl, timeout_ms: timeoutMs } = parsed.data.ddc_data;
      return {
        kind: "deviceDataCollection",
        iframeUrl,
        ...(timeoutMs !== undefined && { timeoutMs }),
      };
    }
    case "three_ds_invoke": {
      const invoke = readThreeDsInvoke(wire["three_ds_data"]);
      return invoke === undefined ? { kind: "invalid", type } : { kind: "threeDs", invoke };
    }
    case "invoke_hidden_iframe": {
      const invoke = readHiddenIframeInvoke(wire["iframe_data"]);
      return invoke === undefined ? { kind: "invalid", type } : { kind: "hiddenIframe", invoke };
    }
    default: {
      return { kind: "unsupported", type };
    }
  }
}
