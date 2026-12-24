// Runs the session table (`session-table.ts`) on `runtime/machine.ts`: the first load, the expiry timer and the listeners.
import type { ApiFailure } from "../../api/failures/map-api-failure.js";
import type { PaymentMethodList } from "../../api/readers/payment-method-list.js";
import type { PaymentSummary } from "../../domain/payment.js";
import { armTimers, createHolder, until } from "../../runtime/machine.js";
import type { Result } from "../../lib/result.js";
import type { ClockPort } from "../../ports/clock.js";
import {
  type ExpiryReason,
  type ListSubject,
  loading,
  type SessionFlowEvent,
  type SessionMachineState,
  sessionTable,
  type SessionTableState,
} from "./session-table.js";

type Load<L> = () => Promise<Result<L, ApiFailure>>;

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
