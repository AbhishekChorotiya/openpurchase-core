// Holds E3 (wallet session tokens) and the payment read with the client secret (E5, for the charge total) for the
// wallets. It is lazy: nothing is requested until the first wallet consumer calls `prepare`, so a card-only page makes no
// E3 call. It never fails the session: every outcome that is not usable tokens becomes `unavailable`.
import type { PaymentsGateway } from "../../api/payments-gateway.js";
import type { PaymentUpdate } from "../../api/readers/payment.js";
import type { SessionTokens, SessionTokenWallet } from "../../api/readers/session-tokens.js";
import type { Logger } from "../../telemetry/logger.js";
import { safe } from "../../telemetry/safe-string.js";

type WalletTokensState =
  | { readonly status: "idle" }
  | { readonly status: "pending" }
  | {
      readonly status: "ready";
      readonly tokens: SessionTokens;
      // The payment as E5 read it when the tokens were requested.
      readonly payment: PaymentUpdate;
    }
  | { readonly status: "unavailable"; readonly reason: "request_failed" | "disposed" };

export interface WalletTokensSlot {
  // Starts E3 and E5 for these wallets on the first call; later calls do nothing. An empty list starts nothing.
  prepare(wallets: readonly SessionTokenWallet[]): void;
  // Requests both again for the wallets of `prepare`, only if it was called. The latest call wins.
  restart(): void;
  state(): WalletTokensState;
  // Called when the state changes; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createWalletTokensSlot(deps: {
  readonly gateway: Pick<PaymentsGateway, "loadSessionTokens" | "retrievePayment">;
  readonly logger: Logger;
}): WalletTokensSlot {
  const { gateway, logger } = deps;
  let current: WalletTokensState = { status: "idle" };
  let wallets: readonly SessionTokenWallet[] = [];
  let generation = 0;
  let callCount = 0;
  let isDisposed = false;
  // Aborts the requests once the answer can no longer be used.
  let inFlight: AbortController | undefined;
  const listeners = new Set<() => void>();

  const set = (next: WalletTokensState): void => {
    current = next;
    for (const listener of [...listeners]) listener();
  };

  const run = async (mine: number, signal: AbortSignal): Promise<void> => {
    let tokens;
    let payment;
    try {
      // E3 is never retried (a repeat makes the backend call Apple again); E5 is a GET and retries.
      [tokens, payment] = await Promise.all([
        gateway.loadSessionTokens({ wallets }, { signal }),
        gateway.retrievePayment({ forceSync: false }, { signal }),
      ]);
    } catch (error) {
      if (isDisposed || mine !== generation) return;
      // SECURITY: only the error class name; the message may contain anything.
      logger.log(
        "exception",
        { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
        "ERROR",
      );
      set({ status: "unavailable", reason: "request_failed" });
      return;
    }
    if (isDisposed || mine !== generation) return;
    set(
      tokens.ok && payment.ok
        ? { status: "ready", tokens: tokens.value, payment: payment.value }
        : { status: "unavailable", reason: "request_failed" },
    );
  };

  const start = (): void => {
    generation += 1;
    callCount += 1;
    inFlight?.abort();
    inFlight = new AbortController();
    logger.log("wallet.session_tokens.requested", {
      wallet_count: wallets.length,
      call_count: callCount,
    });
    // An answer from before a restart no longer fits the payment, so it is not kept readable.
    set({ status: "pending" });
    const mine = generation;
    // `run` handles its own failures; the catch covers a throwing logger.
    run(mine, inFlight.signal).catch(() => {
      if (!isDisposed && mine === generation)
        set({ status: "unavailable", reason: "request_failed" });
    });
  };

  return {
    prepare(requested) {
      if (isDisposed || current.status !== "idle" || requested.length === 0) return;
      wallets = requested;
      start();
    },
    restart() {
      if (isDisposed || current.status === "idle") return;
      start();
    },
    state: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      isDisposed = true;
      generation += 1;
      inFlight?.abort();
      inFlight = undefined;
      listeners.clear();
      current = { status: "unavailable", reason: "disposed" };
    },
  };
}
