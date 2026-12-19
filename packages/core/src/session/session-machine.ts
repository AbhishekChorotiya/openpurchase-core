// XState machine for the session lifecycle and its expiry timer.
import { assign, createActor, fromPromise, setup, waitFor } from "xstate";

import type { ApiFailure } from "../api/map-api-failure.js";
import type { PaymentMethodList } from "../api/readers/payment-method-list.js";
import { isTerminalPaymentStatus } from "../domain/payment-status.js";
import { type PaymentSummary } from "../domain/payment.js";
import type { Result } from "../lib/result.js";
import type { ClockPort } from "../ports/clock.js";

export type SessionMachineState =
  "loading" | "ready" | "refreshing" | "busy" | "completed" | "expired" | "failed" | "destroyed";

export type SessionFlowEvent =
  | { readonly type: "flow.start" }
  | { readonly type: "flow.end"; readonly payment: PaymentSummary }
  | { readonly type: "flow.expired" }
  // A refresh started; only `ready` takes it, so a refresh and a confirm never overlap.
  | { readonly type: "refresh.start" }
  // A refresh answered; only `refreshing` takes it, so a running flow keeps the list it started with.
  | { readonly type: "list.refreshed"; readonly list: PaymentMethodList }
  // A refresh failed or was aborted without changing the session.
  | { readonly type: "refresh.end" };

// What ended the session: the backend said so during a flow or a refresh, or the expiry timer fired.
type ExpiryReason = "backend" | "timer";

interface SessionMachineSnapshot {
  readonly state: SessionMachineState;
  readonly expiry: ExpiryReason | undefined;
  readonly list: PaymentMethodList | undefined;
  readonly failure: ApiFailure | undefined;
  readonly bug: unknown;
}

export interface SessionActor {
  readonly settled: Promise<SessionMachineSnapshot>;
  current(): SessionMachineSnapshot;
  subscribe(listener: (snapshot: SessionMachineSnapshot) => void): void;
  send(event: SessionFlowEvent): void;
  // Why a flow or a refresh cannot start now: the state that refuses it, or nothing when `flow.start` and `refresh.start`
  // would both be taken (only `ready` takes them).
  startRefusal(): Exclude<SessionMachineState, "ready"> | undefined;
  stop(): void;
}

type Load = () => Promise<Result<PaymentMethodList, ApiFailure>>;

// setTimeout fires immediately above 2^31-1 ms, but session_expiry can be 3 months out; re-arm in steps of this size.
const MAX_TIMER_MS = 2_147_483_647;

const isExpiredFailure = (failure: ApiFailure): boolean =>
  failure.kind === "error" && failure.error.code === "session_expired";

interface MachineTypes {
  readonly context: Omit<SessionMachineSnapshot, "state"> & { readonly now: () => number };
  readonly events: { readonly type: "session.destroy" } | SessionFlowEvent;
  readonly input: { readonly now: () => number };
}

// XState reads only the type of `types`; these values are never used at run time.
function machineTypes(): MachineTypes {
  const now = (): number => 0;
  return {
    context: { expiry: undefined, list: undefined, failure: undefined, bug: undefined, now },
    events: { type: "session.destroy" },
    input: { now },
  };
}

const machine = setup({
  types: machineTypes(),
  actors: {
    load: fromPromise<Result<PaymentMethodList, ApiFailure>>(() =>
      Promise.reject(new Error("`load` is provided by the engine")),
    ),
  },
  delays: {
    // `now` must read the same clock (ClockPort) the actor's timer runs on.
    untilExpiry: ({ context }) => {
      const expiresAt = context.list?.payment.expiresAt;
      const remaining = expiresAt === undefined ? 0 : Date.parse(expiresAt) - context.now();
      return Math.min(Math.max(0, remaining), MAX_TIMER_MS);
    },
  },
  guards: {
    isTerminal: ({ context }) =>
      context.list !== undefined && isTerminalPaymentStatus(context.list.payment.status),
    hasExpiry: ({ context }) => context.list?.payment.expiresAt !== undefined,
    isPastExpiry: ({ context }) => {
      const expiresAt = context.list?.payment.expiresAt;
      return expiresAt !== undefined && Date.parse(expiresAt) <= context.now();
    },
  },
}).createMachine({
  id: "session",
  context: ({ input }) => ({
    now: input.now,
    list: undefined,
    failure: undefined,
    bug: undefined,
    expiry: undefined,
  }),
  initial: "loading",
  on: { "session.destroy": ".destroyed" },
  states: {
    loading: {
      invoke: {
        src: "load",
        onDone: [
          {
            guard: ({ event }) => event.output.ok,
            target: "loaded",
            actions: assign({
              list: ({ event }) => (event.output.ok ? event.output.value : undefined),
            }),
          },
          {
            guard: ({ event }) => !event.output.ok && isExpiredFailure(event.output.error),
            target: "expired",
          },
          {
            target: "failed",
            actions: assign({
              failure: ({ event }) => (event.output.ok ? undefined : event.output.error),
            }),
          },
        ],
        onError: { target: "failed", actions: assign({ bug: ({ event }) => event.error }) },
      },
    },
    loaded: {
      always: [{ guard: "isTerminal", target: "completed" }, { target: "ready" }],
    },
    ready: {
      on: {
        "flow.start": "busy",
        "refresh.start": "refreshing",
      },
      after: {
        untilExpiry: [
          { guard: "isPastExpiry", target: "expired", actions: assign({ expiry: "timer" }) },
          { guard: "hasExpiry", target: "ready", reenter: true },
        ],
      },
    },
    // A refresh is loading the list again. The expiry timer keeps running, as in `ready`.
    refreshing: {
      on: {
        // Re-enters through `loaded`: a terminal status completes the session and the expiry timer re-arms.
        "list.refreshed": {
          target: "loaded",
          actions: assign({ list: ({ event }) => event.list }),
        },
        "refresh.end": "ready",
        // The backend ended the session during the refresh.
        "flow.expired": { target: "expired", actions: assign({ expiry: "backend" }) },
      },
      after: {
        untilExpiry: [
          { guard: "isPastExpiry", target: "expired", actions: assign({ expiry: "timer" }) },
          { guard: "hasExpiry", target: "refreshing", reenter: true },
        ],
      },
    },
    // No expiry timer while busy, so a running flow is never cut off; `ready` rechecks expiry on exit.
    busy: {
      on: {
        "flow.end": {
          target: "loaded",
          actions: assign({
            list: ({ context, event }) =>
              context.list && { ...context.list, payment: event.payment },
          }),
        },
        "flow.expired": { target: "expired", actions: assign({ expiry: "backend" }) },
      },
    },
    completed: {},
    expired: {},
    failed: { type: "final" },
    destroyed: { type: "final" },
  },
});

export function startSessionMachine(load: Load, clock: ClockPort): SessionActor {
  const actor = createActor(machine.provide({ actors: { load: fromPromise(load) } }), {
    clock,
    input: { now: () => clock.now() },
  });
  const toSnapshot = (): SessionMachineSnapshot => {
    const { value, context } = actor.getSnapshot();
    // `loaded` is transient (`always`), so it is never observed outside the machine.
    return {
      state: value === "loaded" ? "loading" : value,
      list: context.list,
      failure: context.failure,
      bug: context.bug,
      expiry: context.expiry,
    };
  };
  actor.start();
  return {
    settled: waitFor(actor, (snapshot) => snapshot.value !== "loading", { timeout: Infinity }).then(
      toSnapshot,
    ),
    current: toSnapshot,
    subscribe(listener) {
      actor.subscribe(() => {
        listener(toSnapshot());
      });
    },
    startRefusal() {
      const { state } = toSnapshot();
      return state === "ready" ? undefined : state;
    },
    send(event) {
      // A flow that ends after `destroy()` has nothing left to update.
      if (actor.getSnapshot().status === "active") actor.send(event);
    },
    stop() {
      // A final state (`failed`, `destroyed`) has already stopped the actor.
      if (actor.getSnapshot().status !== "active") return;
      actor.send({ type: "session.destroy" });
      actor.stop();
    },
  };
}
