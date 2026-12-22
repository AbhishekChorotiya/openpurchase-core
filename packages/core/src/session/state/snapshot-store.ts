// The session's read-only snapshot store: a holder of the latest snapshot, with isolated listeners.
import { createHolder } from "../../runtime/machine.js";

export interface ReadableStore<T> {
  getState(): T;
  subscribe(listener: (state: T, previous: T) => void): () => void;
}

// The engine is the only writer: `write` stays inside it, only `readable` is handed out.
export function createSnapshotStore<S extends object>(
  initial: S,
  onError: (error: unknown) => void,
): {
  readonly readable: ReadableStore<S>;
  write(next: S): void;
} {
  // Replace, never merge: a snapshot is always complete and frozen. The same snapshot again is not a change.
  const holder = createHolder<S, S, "same">(
    Object.freeze(initial),
    (state, next) => (Object.is(state, next) ? { refused: "same" } : { to: Object.freeze(next) }),
    onError,
  );
  return {
    readable: {
      getState: () => holder.get(),
      subscribe: (listener) =>
        holder.subscribe((state, previous) => {
          listener(state, previous);
        }),
    },
    write(next) {
      holder.dispatch(next);
    },
  };
}
