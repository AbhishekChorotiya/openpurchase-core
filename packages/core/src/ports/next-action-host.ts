// NextActionHost: what the platform does for a next action that leaves the engine (navigation, hidden frames).

/** Why the engine asks the merchant page to navigate. */
export type NavigationReason = "redirect_to_url" | "ddc_redirect";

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

export interface NextActionHost {
  /** Asks the merchant page to navigate to `url`. `accepted: false` means it refused (policy or no confirm running). */
  navigate(url: string, reason: NavigationReason): Promise<{ readonly accepted: boolean }>;
  /** Loads `url` in a hidden frame and resolves with the first valid backend message, or why there was none. */
  runDdc(
    url: string,
    options: { readonly timeoutMs: number; readonly signal: AbortSignal },
  ): Promise<DdcOutcome>;
}
