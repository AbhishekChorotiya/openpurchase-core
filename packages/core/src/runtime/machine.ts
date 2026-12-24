// The runtime of a transition table: a result type, a holder and two helpers. A machine is a pure `transition(state, event)`
// in its own file (a `switch` over the state, an inner `switch` over the event) plus an optional pure `timers(state)`;
// nothing here knows any machine. Effects (aborts, logs, promises) are done by the caller from what it observes.
import type { ClockPort } from "../ports/clock.js";

/** A transition either moves to a new state or refuses with a reason (for an ignored event: the state's own type). */
export type Moved<State, Refusal> = { readonly to: State } | { readonly refused: Refusal };

export interface Holder<State, Event, Refusal> {
  get(): State;
  /** Applies the event now and returns why it was refused, or nothing. Listeners hear accepted events in order. */
  dispatch(event: Event): Refusal | undefined;
  /** `listener(state, previous, event)` is told after each accepted event; returns the unsubscribe. */
  subscribe(listener: (state: State, previous: State, event: Event) => void): () => void;
}

// The reporter is a listener's last resort: if it fails too, the others must still hear.
function reportSafely(onError: (error: unknown) => void, error: unknown): void {
  try {
    onError(error);
  } catch {
    // Nothing left to tell.
  }
}

/**
 * Holds the state of one machine. The state changes at once, so a refusal is answered at once. Listeners are told in
 * order, also for an event dispatched from a listener (the notifications queue, the transitions do not). A listener that
 * throws goes to `onError` and never stops the others or escapes `dispatch` (nor does an `onError` that throws). A listener
 * that unsubscribed is not told again, not even about an event queued before it left.
 */
export function createHolder<State, Event, Refusal>(
  initial: State,
  transition: (state: State, event: Event) => Moved<State, Refusal>,
  onError: (error: unknown) => void,
): Holder<State, Event, Refusal> {
  let state = initial;
  const listeners = new Set<(state: State, previous: State, event: Event) => void>();
  const heard: (readonly [State, State, Event])[] = [];
  let isTelling = false;
  return {
    get: () => state,
    dispatch(event) {
      const moved = transition(state, event);
      if ("refused" in moved) return moved.refused;
      heard.push([moved.to, state, event]);
      state = moved.to;
      if (isTelling) return undefined;
      isTelling = true;
      try {
        for (let next = heard.shift(); next !== undefined; next = heard.shift()) {
          for (const listener of [...listeners]) {
            if (!listeners.has(listener)) continue;
            try {
              listener(...next);
            } catch (error) {
              reportSafely(onError, error);
            }
          }
        }
      } finally {
        isTelling = false;
      }
      return undefined;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** A timer a state asks for: `event` is dispatched `after` ms after it was armed. The same `key` and `after`: left running. */
export interface Timer<Event> {
  readonly key: string;
  readonly after: number;
  readonly event: Event;
}

/**
 * After every change, makes the armed timers equal `timers(state)`: a new one is armed, one no longer named is cleared, one
 * with the same key and `after` keeps running (so a cap spans the states that name it). Returns the stop.
 * Elapsed time only: the clock's `setTimeout`, never `now()`, so a stepped wall clock changes nothing. A timer is armed
 * on a state change only; the event it dispatches is one its state accepts, and the next state does not name it again.
 */
export function armTimers<State, Event, Refusal>(
  holder: Holder<State, Event, Refusal>,
  timers: (state: State) => readonly Timer<Event>[],
  clock: ClockPort,
): () => void {
  const armed = new Map<string, { readonly after: number; readonly handle: unknown }>();
  const sync = (state: State): void => {
    const wanted = timers(state);
    for (const [key, one] of armed) {
      if (wanted.some((timer) => timer.key === key && timer.after === one.after)) continue;
      clock.clearTimeout(one.handle);
      armed.delete(key);
    }
    for (const { key, after, event } of wanted) {
      if (armed.has(key)) continue;
      const handle = clock.setTimeout(() => {
        armed.delete(key);
        holder.dispatch(event);
      }, after);
      armed.set(key, { after, handle });
    }
  };
  sync(holder.get());
  const unsubscribe = holder.subscribe(sync);
  return () => {
    unsubscribe();
    for (const one of armed.values()) clock.clearTimeout(one.handle);
    armed.clear();
  };
}

/** Resolves with the first state (and the event that made it) that `isDone` accepts; at once, with no event, if the state already is. */
export function until<State, Event, Refusal>(
  holder: Holder<State, Event, Refusal>,
  isDone: (state: State) => boolean,
): Promise<{ readonly state: State; readonly event: Event | undefined }> {
  const current = holder.get();
  if (isDone(current)) return Promise.resolve({ state: current, event: undefined });
  return new Promise((resolve) => {
    const stop = holder.subscribe((state, previous, event) => {
      if (!isDone(state)) return;
      stop();
      resolve({ state, event });
    });
  });
}
