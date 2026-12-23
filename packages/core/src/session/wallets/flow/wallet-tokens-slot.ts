// Holds E3 (wallet session tokens, one call per wallet) and the payment read with the client secret (E5, for the charge
// total) for the wallets. It is lazy: nothing is requested until the first wallet consumer calls `prepare`, so a card-only
// page makes no E3 call. It never fails the session: a failed E5 becomes `unavailable`, a failed E3 call only its wallet.
import type { PaymentsGateway } from "../../../api/gateway/payments.js";
import type { PaymentUpdate } from "../../../api/readers/payment.js";
import type { SessionTokens } from "../../../api/readers/session-tokens/read-session-tokens.js";
import type { SessionTokenWallet } from "../../../api/readers/session-tokens/session-token-entry.js";
import type { Logger } from "../../../telemetry/logger.js";
import { safe } from "../../../telemetry/safe-string.js";

type WalletTokensState =
  | { readonly status: "idle" }
  | { readonly status: "pending" }
  | {
      readonly status: "ready";
      readonly tokens: SessionTokens;
      // The payment as E5 read it when the tokens were requested.
      readonly payment: PaymentUpdate;
      // Wallets whose E3 call is still out, and those whose call failed. Each affects only its own wallet.
      readonly waiting: readonly SessionTokenWallet[];
      readonly failed: readonly SessionTokenWallet[];
    }
  | { readonly status: "unavailable"; readonly reason: "request_failed" | "disposed" };

export interface WalletTokensSlot {
  // Starts E5 and one E3 call per wallet on the first call. A later call requests E3 only for the wallets not requested
  // yet, so one wallet's answer or failure never touches another's. An empty list starts nothing.
  prepare(wallets: readonly SessionTokenWallet[]): void;
  // Requests both again for the wallets of `prepare`, only if it was called. The latest call wins.
  restart(): void;
  state(): WalletTokensState;
  // Called when the state changes; returns the unsubscribe.
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export function createWalletTokensSlot(dependencies: {
  readonly gateway: Pick<PaymentsGateway, "loadSessionTokens" | "retrievePayment">;
  readonly logger: Logger;
}): WalletTokensSlot {
  const { gateway, logger } = dependencies;
  let current: WalletTokensState = { status: "idle" };
  let wallets: readonly SessionTokenWallet[] = [];
  // Of the current start: E5's answer, and each wallet's E3 answer (undefined when its call failed).
  let payment: PaymentUpdate | undefined;
  let answers = new Map<SessionTokenWallet, SessionTokens | undefined>();
  let generation = 0;
  let callCount = 0;
  let isDisposed = false;
  // Aborts the requests once the answers can no longer be used.
  let inFlight: AbortController | undefined;
  const listeners = new Set<() => void>();

  const set = (next: WalletTokensState): void => {
    current = next;
    for (const listener of [...listeners]) listener();
  };

  const isStale = (mine: number): boolean => isDisposed || mine !== generation;

  const publish = (): void => {
    if (payment === undefined) return;
    const entries: SessionTokens["entries"][number][] = [];
    const unavailable: SessionTokens["unavailable"][number][] = [];
    const waiting: SessionTokenWallet[] = [];
    const failed: SessionTokenWallet[] = [];
    for (const wallet of wallets) {
      if (!answers.has(wallet)) waiting.push(wallet);
      else {
        const answer = answers.get(wallet);
        if (answer === undefined) failed.push(wallet);
        else {
          entries.push(...answer.entries);
          unavailable.push(...answer.unavailable);
        }
      }
    }
    set({ status: "ready", tokens: { entries, unavailable }, payment, waiting, failed });
  };

  const breakSlot = (mine: number, error: unknown): void => {
    if (isStale(mine)) return;
    // SECURITY: only the error class name; the message may contain anything.
    logger.log(
      "exception",
      { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
      "ERROR",
    );
    set({ status: "unavailable", reason: "request_failed" });
  };

  // E3 is never retried (a repeat makes the backend call Apple again) and is one call per wallet, so a wallet's failure
  // (the backend fails the whole call when Apple's session fails) cannot take another wallet down with it.
  const requestWallet = async (
    wallet: SessionTokenWallet,
    mine: number,
    signal: AbortSignal,
  ): Promise<void> => {
    callCount += 1;
    logger.log("wallet.session_tokens.requested", { wallet_count: 1, call_count: callCount });
    let answer: SessionTokens | undefined;
    try {
      const result = await gateway.loadSessionTokens({ wallets: [wallet] }, { signal });
      answer = result.ok ? result.value : undefined;
    } catch (error) {
      if (isStale(mine)) return;
      logger.log(
        "exception",
        { "exception.type": safe(error instanceof Error ? error.name : typeof error) },
        "ERROR",
      );
    }
    if (isStale(mine)) return;
    answers.set(wallet, answer);
    publish();
  };

  // E5 is a GET and retries.
  const requestPayment = async (mine: number, signal: AbortSignal): Promise<void> => {
    let result;
    try {
      result = await gateway.retrievePayment({ forceSync: false }, { signal });
    } catch (error) {
      breakSlot(mine, error);
      return;
    }
    if (isStale(mine)) return;
    if (!result.ok) {
      set({ status: "unavailable", reason: "request_failed" });
      return;
    }
    payment = result.value;
    publish();
  };

  const request = (requested: readonly SessionTokenWallet[], mine: number, signal: AbortSignal) => {
    for (const wallet of requested) {
      // `requestWallet` handles its own failures; the catch covers a throwing logger.
      requestWallet(wallet, mine, signal).catch((error: unknown) => {
        breakSlot(mine, error);
      });
    }
  };

  const start = (): void => {
    generation += 1;
    const mine = generation;
    inFlight?.abort();
    inFlight = new AbortController();
    payment = undefined;
    answers = new Map();
    // An answer from before a restart no longer fits the payment, so it is not kept readable.
    set({ status: "pending" });
    requestPayment(mine, inFlight.signal).catch((error: unknown) => {
      breakSlot(mine, error);
    });
    request(wallets, mine, inFlight.signal);
  };

  return {
    prepare(requested) {
      if (isDisposed || current.status === "unavailable") return;
      if (current.status === "idle") {
        if (requested.length === 0) return;
        wallets = requested;
        start();
        return;
      }
      const added = requested.filter((wallet) => !wallets.includes(wallet));
      if (added.length === 0 || inFlight === undefined) return;
      wallets = [...wallets, ...added];
      publish();
      request(added, generation, inFlight.signal);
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
