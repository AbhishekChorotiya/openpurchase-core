// NextActionHost: what the platform does for a next action that leaves the engine (navigation, hidden frames).
import type { BackendMessage } from "./next-action-presenter.js";

/** Why the engine asks the merchant page to navigate. */
export type NavigationReason = "redirect_to_url" | "ddc_redirect" | "frame_redirect";

/** How a device data collection (DDC) frame ended. */
export type DdcOutcome =
  | {
      readonly kind: "message";
      readonly redirectMode: "required" | "if_required";
      readonly url: string;
    }
  | { readonly kind: "timeout" }
  | { readonly kind: "frame_error" }
  | { readonly kind: "aborted" };

/** How a hidden 3DS method frame ended. */
export type ThreeDsMethodOutcome =
  | { readonly kind: "completed" }
  | { readonly kind: "timeout" }
  | { readonly kind: "frame_error" }
  | { readonly kind: "aborted" };

/** How a hidden authorize frame ended. */
export type AuthorizeOutcome =
  | { readonly kind: "message"; readonly message: BackendMessage }
  | { readonly kind: "timeout" }
  | { readonly kind: "frame_error" }
  | { readonly kind: "aborted" };

export interface NextActionHost {
  /** Asks the merchant page to navigate to `url`. `accepted: false` means it refused (policy or no confirm running). */
  navigate(url: string, reason: NavigationReason): Promise<{ readonly accepted: boolean }>;
  /** Loads `url` in a hidden frame and resolves with the first valid backend message, or why there was none. */
  runDdc(
    url: string,
    options: { readonly timeoutMs: number; readonly signal: AbortSignal },
  ): Promise<DdcOutcome>;
  /**
   * Runs the 3DS method step: POSTs `{ [fieldName]: value }` to `url` from a hidden frame.
   * Completion contract: `completion: 'message'` ends on the first valid message from the method frame's
   * window, `'load'` on the frame's load event. Either is armed only after the form has been submitted, so the
   * initial `about:blank` load of the new frame never counts. Resolves `timeout` after `timeoutMs`.
   */
  runThreeDsMethod(
    request: {
      readonly url: string;
      readonly fieldName: string;
      readonly value: string;
      readonly completion: "message" | "load";
    },
    options: { readonly timeoutMs: number; readonly signal: AbortSignal },
  ): Promise<ThreeDsMethodOutcome>;
  /**
   * Loads the authorize `url` in a hidden frame and resolves with the first valid backend message from the
   * frame's window, whose origin is one of `messageOrigins`; a message from any other origin is ignored.
   */
  runAuthorize(
    request: { readonly url: string; readonly messageOrigins: readonly string[] },
    options: { readonly timeoutMs: number; readonly signal: AbortSignal },
  ): Promise<AuthorizeOutcome>;
}
