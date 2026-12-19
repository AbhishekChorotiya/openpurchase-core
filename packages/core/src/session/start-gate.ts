// The one start gate: "may this start now?" for every entry point. The session machine decides for the session (it takes
// `flow.start` and `refresh.start` in `ready` only, so a refused start is answered at once and changes nothing); the gate adds
// the one rule the machine does not know: a wallet sheet in the way. Callers map the refusal to their own answer.
import { createHolder } from "../lib/machine.js";
import type { SessionActor } from "./session-machine.js";
import type { ReadableStore } from "./snapshot-store.js";

export type StartKind =
  | "confirm" // the merchant's confirm()
  | "refresh"
  | "click" // a wallet button opened its sheet
  | "order" // a wallet's popup asks for an order
  | "authorize" // the customer approved in a sheet
  | "validate" // a wallet asks for a merchant session while its sheet opens
  | "wallet-confirm"; // the confirm a sheet's own flow runs (its sheet is occupied by definition)

/** Why a start is refused: the session's state, or `sheet` when another wallet sheet is in the way. */
export type StartRefusal = "destroyed" | "expired" | "completed" | "busy" | "refreshing" | "sheet";

export interface StartGate {
  /** What a start of this kind would meet now; changes nothing. `sheetId`: the sheet that starts (it is not in its own way). */
  check(kind: StartKind, sheetId?: string): StartRefusal | undefined;
  /** Starts a confirm or a refresh: refused, nothing changed; accepted, the session machine is already `busy` or `refreshing`. */
  begin(kind: "confirm" | "wallet-confirm" | "refresh"): StartRefusal | undefined;
  /** True while a wallet button cannot start anything (session busy, refreshing or ended, or a sheet occupied). */
  readonly busy: ReadableStore<boolean>;
}

export interface SheetOccupancy {
  /** Whether any sheet other than `exceptId` is occupied. */
  isOccupied(exceptId?: string): boolean;
  subscribe(listener: () => void): () => void;
}

export function createStartGate({
  session,
  sheets,
  onError,
}: {
  readonly session: Pick<SessionActor, "startRefusal" | "send" | "subscribe">;
  readonly sheets: SheetOccupancy;
  readonly onError: (error: unknown) => void;
}): StartGate {
  // A start sent from inside a session listener is queued by the actor: the state is still `ready` when `begin` returns, so a
  // second start in the same tick would be accepted. The flag holds the queued start until the session reports a change.
  const queued = { isStart: false };
  const check = (kind: StartKind, sheetId?: string): StartRefusal | undefined => {
    if (queued.isStart) return "busy";
    const refused = session.startRefusal();
    if (refused === "loading" || refused === "failed") return "destroyed";
    if (refused !== undefined) return refused;
    return kind !== "wallet-confirm" && sheets.isOccupied(sheetId) ? "sheet" : undefined;
  };
  // A holder of one boolean gives the store isolated listeners that hear changes only.
  const busy = createHolder<boolean, boolean, "same">(
    check("click") !== undefined,
    (state, next) => (state === next ? { refused: "same" } : { to: next }),
    onError,
  );
  const update = (): void => {
    queued.isStart = false;
    busy.dispatch(check("click") !== undefined);
  };
  session.subscribe(update);
  sheets.subscribe(update);
  return {
    check,
    begin(kind) {
      const refused = check(kind);
      if (refused !== undefined) return refused;
      session.send({ type: kind === "refresh" ? "refresh.start" : "flow.start" });
      queued.isStart = session.startRefusal() === undefined;
      return undefined;
    },
    busy: {
      getState: () => busy.get(),
      subscribe: (listener) =>
        busy.subscribe((state, previous) => {
          listener(state, previous);
        }),
    },
  };
}
