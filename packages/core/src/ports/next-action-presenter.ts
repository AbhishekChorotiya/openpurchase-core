// NextActionPresenter: shows the next-action views that need the customer (3DS challenge, frame redirect) on a platform surface.
import type { Sensitive } from "../lib/sensitive.js";

/**
 * A completion message from a backend page (the page the ACS or a redirect posts back to).
 * The platform has already checked its source window, its origin and its shape; the engine only decides what to do next.
 */
export type BackendMessage =
  // Poll `GET /poll/status/{pollId}`, then retrieve. `frequency` and `delaySecs` are unclamped.
  | {
      readonly kind: "poll_status";
      readonly pollId: string;
      readonly frequency: number;
      readonly delaySecs: number;
    }
  // The payment moved on server-side: reconcile with the bounded retrieve poll.
  | { readonly kind: "openurl_if_required" }
  | {
      readonly kind: "redirect";
      readonly url: string;
      readonly redirectMode: "required" | "if_required";
    };

export type NextActionView =
  | {
      readonly type: "three_ds_challenge";
      // The engine does not build the form; the platform POSTs `{ [fieldName]: value }` to `url` inside a frame it owns.
      readonly request: {
        readonly url: string;
        readonly fieldName: string;
        // SECURITY: the creq. It may only travel on the private link to the overlay, and is never logged.
        readonly value: Sensitive<string>;
      };
      // Origins a completion message may come from, besides the frame's own window being the source.
      readonly messageOrigins: readonly string[];
    }
  | {
      readonly type: "redirect";
      // Already URL-policy checked and normalized.
      readonly url: string;
      readonly target: "frame";
      readonly messageOrigins: readonly string[];
    };

export type PresenterOutcome =
  // The first valid message from the shown frame.
  | { readonly type: "completed"; readonly message: BackendMessage }
  // Close button or Escape. Not a verdict: the engine reconciles with the backend first.
  | { readonly type: "dismissed"; readonly reason: "close" | "escape" };

export interface NextActionPresenter {
  /**
   * Shows `view` and resolves once it completes or the customer dismisses it. Aborting `signal` tears the view
   * down (a timer in the engine, destroy()); the result is then ignored. Must not reject: a view that could
   * not be shown resolves `dismissed`.
   */
  present(
    view: NextActionView,
    options: { readonly signal: AbortSignal },
  ): Promise<PresenterOutcome>;
}
