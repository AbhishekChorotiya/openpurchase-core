// The order a wallet's button creates for one click (PayPal: the backend's order, made while the popup opens). One per
// issued sheet, one at a time, a few in all: the page that asks for orders is a vendor-script realm, so the controller
// treats every request as untrusted input (m3 step 4 decision A2). The order id stays here, in controller memory.
export const MAX_ORDERS_PER_SHEET = 3;

type Phase = "idle" | "pending" | "issued" | "approved";

// One request for an order. Exactly one of `issue` and `fail` ends it.
export interface OrderAttempt {
  // Aborts when the page's link closes or the order is cancelled.
  readonly signal: AbortSignal;
  // The backend's answer; kept unless the attempt was aborted or replaced meanwhile (then it is ignored).
  issue(id: string): boolean;
  // True when this attempt was still the current one (a stale attempt changes nothing and returns false).
  fail(): boolean;
}

export interface WalletOrder {
  // Refused while one is pending or approved but not confirmed yet, and after the cap.
  begin(link: AbortSignal): OrderAttempt | "busy" | "limit";
  // The id the customer may approve; absent without an issued order.
  id(): string | undefined;
  // The first authorization of the issued order. Only its caller may `release`.
  claim(): boolean;
  // The popup was cancelled or the sheet closed: aborts a pending order and forgets an issued one. An approved one runs on.
  cancel(): void;
  // An approval ended (paid, refused, expired): the id is spent, a new order needs a new request.
  release(): void;
}

export function createWalletOrder(): WalletOrder {
  let phase: Phase = "idle";
  let count = 0;
  let issuedId: string | undefined;
  let current: AbortController | undefined;
  const reset = (): void => {
    phase = "idle";
    issuedId = undefined;
    current = undefined;
  };
  return {
    begin(link) {
      if (phase === "pending" || phase === "approved") return "busy";
      if (count >= MAX_ORDERS_PER_SHEET) return "limit";
      count += 1;
      const mine = new AbortController();
      const onLink = (): void => {
        mine.abort(link.reason);
      };
      if (link.aborted) onLink();
      else link.addEventListener("abort", onLink, { once: true });
      phase = "pending";
      issuedId = undefined;
      current = mine;
      return {
        signal: mine.signal,
        issue(id) {
          link.removeEventListener("abort", onLink);
          if (current !== mine || mine.signal.aborted) return false;
          phase = "issued";
          issuedId = id;
          return true;
        },
        fail() {
          link.removeEventListener("abort", onLink);
          if (current !== mine) return false;
          reset();
          return true;
        },
      };
    },
    id: () => (phase === "issued" || phase === "approved" ? issuedId : undefined),
    claim() {
      if (phase !== "issued") return false;
      phase = "approved";
      return true;
    },
    cancel() {
      if (phase === "approved") return;
      current?.abort();
      reset();
    },
    release() {
      if (phase === "approved") reset();
    },
  };
}
