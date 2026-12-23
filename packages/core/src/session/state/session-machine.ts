// The session lifecycle and its expiry timer as a transition table on `runtime/machine.ts`. The table is pure (the wall clock is
// read through the injected `now`); the load, the expiry timer and the listeners are the runtime's job, below the table.
import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import { isTerminalPaymentStatus } from "../../domain/payment-status.js";
import type { PaymentSummary } from "../../domain/payment.js";
import { armTimers, createHolder, type Moved, type Timer, until } from "../../runtime/machine.js";
import type { Result } from "../../lib/result.js";
import type { ClockPort } from "../../ports/clock.js";

export type SessionMachineState =
  "loading" | "ready" | "refreshing" | "busy" | "completed" | "expired" | "failed" | "destroyed";

// `E` is what a flow ends with: the payment for a payment session, whether the method was stored for a tokenization session.
export type SessionFlowEvent<L = PaymentMethodList, E = PaymentSummary> =
  | { readonly type: "flow.start" }
  | { readonly type: "flow.end"; readonly ended: E }
  | { readonly type: "flow.expired" }
  // A refresh started; only `ready` takes it, so a refresh and a confirm never overlap.
  | { readonly type: "refresh.start" }
  // A refresh answered; only `refreshing` takes it, so a running flow keeps the list it started with.
  | { readonly type: "list.refreshed"; readonly list: L }
  // A refresh failed or was aborted without changing the session.
  | { readonly type: "refresh.end" };

type Load<L> = () => Promise<Result<L, ApiFailure>>;

export type SessionTableEvent<L = PaymentMethodList, E = PaymentSummary> =
  | SessionFlowEvent<L, E>
  | { readonly type: "session.destroy" }
  // Fed by the runtime: the load answered or threw, and the expiry timer fired. Never by a caller.
  | { readonly type: "load.done"; readonly result: Result<L, ApiFailure> }
  | { readonly type: "load.threw"; readonly bug: unknown }
  | { readonly type: "expiry.due" };

// What ended the session: the backend said so during a flow or a refresh, or the expiry timer fired.
type ExpiryReason = "backend" | "timer";

export interface SessionTableState<L = PaymentMethodList> {
  readonly type: SessionMachineState;
  readonly expiry: ExpiryReason | undefined;
  readonly list: L | undefined;
  readonly failure: ApiFailure | undefined;
  readonly bug: unknown;
}

interface SessionMachineSnapshot<L> {
  readonly state: SessionMachineState;
  readonly expiry: ExpiryReason | undefined;
  readonly list: L | undefined;
  readonly failure: ApiFailure | undefined;
  readonly bug: unknown;
}

export interface SessionActor<L = PaymentMethodList, E = PaymentSummary> {
  readonly settled: Promise<SessionMachineSnapshot<L>>;
  current(): SessionMachineSnapshot<L>;
  subscribe(listener: (snapshot: SessionMachineSnapshot<L>) => void): void;
  send(event: SessionFlowEvent<L, E>): void;
  // Why a flow or a refresh cannot start now: the state that refuses it, or nothing when `flow.start` and `refresh.start`
  // would both be taken (only `ready` takes them).
  startRefusal(): Exclude<SessionMachineState, "ready"> | undefined;
  stop(): void;
}

// setTimeout fires immediately above 2^31-1 ms, but session_expiry can be 3 months out; re-arm in steps of this size.
const MAX_TIMER_MS = 2_147_483_647;

const isExpiredFailure = (failure: ApiFailure): boolean =>
  failure.kind === "error" && failure.error.code === "session_expired";

// What the table reads of a session's list, so the same lifecycle serves every kind of session.
export interface ListSubject<L, E = PaymentSummary> {
  // When the session ends by itself (an ISO timestamp), if it does.
  expiresAt(list: L): string | undefined;
  // The list's own state ends the session: it completes.
  isEnded(list: L): boolean;
  // The list a flow ends with.
  endFlow(list: L, event: Extract<SessionFlowEvent<L, E>, { readonly type: "flow.end" }>): L;
}

// A payment session: it ends with the payment, and a flow brings the payment it ended with.
export const PAYMENT_LIST_SUBJECT: ListSubject<PaymentMethodList> = {
  expiresAt: (list) => list.payment.expiresAt,
  isEnded: (list) => isTerminalPaymentStatus(list.payment.status),
  endFlow: (list, event) => ({ ...list, payment: event.ended }),
};

const loading = <L>(): SessionTableState<L> => ({
  type: "loading",
  expiry: undefined,
  list: undefined,
  failure: undefined,
  bug: undefined,
});

const expiredByBackend = <L>(
  state: SessionTableState<L>,
): Moved<SessionTableState<L>, SessionMachineState> => ({
  to: { ...state, type: "expired", expiry: "backend" },
});

export function sessionTable<L, E = PaymentSummary>(
  now: () => number,
  subject: ListSubject<L, E>,
): {
  readonly transition: (
    state: SessionTableState<L>,
    event: SessionTableEvent<L, E>,
  ) => Moved<SessionTableState<L>, SessionMachineState>;
  readonly timers: (state: SessionTableState<L>) => readonly Timer<SessionTableEvent<L, E>>[];
} {
  // A list arrived (the first, a refreshed one, or the one a flow ended with): an ended list completes the session.
  const loaded = (
    state: SessionTableState<L>,
    list: L | undefined,
  ): Moved<SessionTableState<L>, SessionMachineState> => {
    const isEnded = list !== undefined && subject.isEnded(list);
    return { to: { ...state, type: isEnded ? "completed" : "ready", list } };
  };
  const expiresAt = (state: SessionTableState<L>): string | undefined =>
    state.list === undefined ? undefined : subject.expiresAt(state.list);
  // The expiry timer's event: the session is over once its expiry has passed; otherwise the timer was early (the clamp), so
  // the same state stays and the timer re-arms.
  const expiryDue = (
    state: SessionTableState<L>,
  ): Moved<SessionTableState<L>, SessionMachineState> => {
    const at = expiresAt(state);
    if (at === undefined) return { refused: state.type };
    return Date.parse(at) <= now()
      ? { to: { ...state, type: "expired", expiry: "timer" } }
      : { to: state };
  };
  return {
    transition(state, event) {
      if (event.type === "session.destroy") {
        return state.type === "failed" || state.type === "destroyed"
          ? { refused: state.type }
          : { to: { ...state, type: "destroyed" } };
      }
      switch (state.type) {
        case "loading":
          switch (event.type) {
            case "load.done": {
              const { result } = event;
              if (result.ok) return loaded(state, result.value);
              return isExpiredFailure(result.error)
                ? { to: { ...state, type: "expired" } }
                : { to: { ...state, type: "failed", failure: result.error } };
            }
            case "load.threw":
              return { to: { ...state, type: "failed", bug: event.bug } };
            default:
              return { refused: state.type };
          }
        case "ready":
          switch (event.type) {
            case "flow.start":
              return { to: { ...state, type: "busy" } };
            case "refresh.start":
              return { to: { ...state, type: "refreshing" } };
            case "expiry.due":
              return expiryDue(state);
            default:
              return { refused: state.type };
          }
        // A refresh is loading the list again. The expiry timer keeps running, as in `ready`.
        case "refreshing":
          switch (event.type) {
            case "list.refreshed":
              return loaded(state, event.list);
            case "refresh.end":
              return { to: { ...state, type: "ready" } };
            case "flow.expired":
              return expiredByBackend(state);
            case "expiry.due":
              return expiryDue(state);
            default:
              return { refused: state.type };
          }
        // No expiry timer while busy, so a running flow is never cut off; `ready` rechecks the expiry on entry.
        case "busy":
          switch (event.type) {
            case "flow.end":
              return loaded(state, state.list && subject.endFlow(state.list, event));
            case "flow.expired":
              return expiredByBackend(state);
            default:
              return { refused: state.type };
          }
        case "completed":
        case "expired":
        case "failed":
        case "destroyed":
          return { refused: state.type };
      }
    },
    timers(state) {
      const at = expiresAt(state);
      if ((state.type !== "ready" && state.type !== "refreshing") || at === undefined) return [];
      const remaining = Date.parse(at) - now();
      return [
        {
          key: "expiry",
          after: Math.min(Math.max(0, remaining), MAX_TIMER_MS),
          event: { type: "expiry.due" },
        },
      ];
    },
  };
}

const toSnapshot = <L>({
  type,
  expiry,
  list,
  failure,
  bug,
}: SessionTableState<L>): SessionMachineSnapshot<L> => ({
  state: type,
  expiry,
  list,
  failure,
  bug,
});

/** Starts loading now. `onError` hears a listener that threw; it never stops the others or the flow that triggered it. */
export function startSessionMachine<L, E = PaymentSummary>(
  load: Load<L>,
  clock: ClockPort,
  subject: ListSubject<L, E>,
  onError: (error: unknown) => void,
): SessionActor<L, E> {
  const table = sessionTable(() => clock.now(), subject);
  const holder = createHolder(loading<L>(), table.transition, onError);
  const stopTimers = armTimers(holder, table.timers, clock);
  // `load` is called now; a throw before its promise exists is a bug like a rejection.
  void new Promise<Result<L, ApiFailure>>((resolve) => {
    resolve(load());
  }).then(
    (result) => holder.dispatch({ type: "load.done", result }),
    (unexpectedError: unknown) => holder.dispatch({ type: "load.threw", bug: unexpectedError }),
  );
  return {
    settled: until(holder, (state) => state.type !== "loading").then(({ state }) =>
      toSnapshot(state),
    ),
    current: () => toSnapshot(holder.get()),
    subscribe(listener) {
      holder.subscribe((state) => {
        listener(toSnapshot(state));
      });
    },
    startRefusal() {
      const { type } = holder.get();
      return type === "ready" ? undefined : type;
    },
    send(event) {
      holder.dispatch(event);
    },
    stop() {
      holder.dispatch({ type: "session.destroy" });
      stopTimers();
    },
  };
}
