// The registry of issued wallet sheets: one holder per sheet (the table in `sheet-machine.ts`), bound to the link that
// built it, with the effects the table cannot have: the abort of an order request, the timers on the injected clock, and the
// merchant's resume promise. It never logs a state or an event (the order id and the resume fields are sensitive).
import type { ConfirmResult } from "../../../public/payment-session.js";
import { armTimers, createHolder, type Holder, until } from "../../../runtime/machine.js";
import type { Sensitive } from "../../../lib/brand.js";
import type { ClockPort } from "../../../ports/clock.js";
import type { SheetOccupancy } from "../../state/start-gate.js";
import type { ChargeQuote, ChargeTotal } from "../sheet/charge-total.js";
import type { CollectOptions, Confirmation } from "../sheet/sheet-options.js";
import {
  type ResumeInput,
  type SheetMachineEvent,
  type SheetMachineRefusal,
  type SheetMachineState,
  isCurrentClick,
  isOccupied,
  sheetTimers,
  sheetTransition,
} from "../sheet/sheet-machine.js";
import type { SupportedWallet } from "../adapters/wallet-adapters.js";

// What the sheet the host shows was built from.
export interface IssuedSheet {
  readonly id: string;
  readonly wallet: SupportedWallet;
  readonly connector: string;
  readonly quote: ChargeQuote;
  readonly charge: ChargeTotal;
  readonly confirmation: Confirmation;
  readonly collect: CollectOptions;
  // The result of this sheet's merchant validation (Apple), a fact about the vendor sheet and not about its lifecycle: set
  // when the validation failed, and a payment authorized on the sheet is then refused.
  isValidationFailed: boolean;
}

// One request for an order. Exactly one of `issue` and `fail` ends it.
export interface OrderAttempt {
  // Aborts when the page's link closes, the order is cancelled or the sheet is left.
  readonly signal: AbortSignal;
  // The backend's answer; kept unless the attempt was aborted or replaced meanwhile (then it is ignored).
  issue(id: Sensitive<string>): boolean;
  // True when this attempt was still the current one (a stale attempt changes nothing and returns false).
  fail(): boolean;
}

type SheetHolder = Holder<SheetMachineState, SheetMachineEvent, SheetMachineRefusal>;

interface Entry {
  readonly sheet: IssuedSheet;
  readonly owner: string;
  readonly holder: SheetHolder;
  attempt: AbortController | undefined;
}

interface Hold {
  readonly sheetId: string;
  // The flow's final answer for the merchant's confirm that resumed it.
  readonly result: Promise<ConfirmResult | undefined>;
  readonly settle: (result: ConfirmResult | undefined) => void;
}

export interface WalletSheets extends SheetOccupancy {
  /** Adds a sheet; refused (false) for a link that was released and after the session ended: such a sheet could never be freed. */
  issue(sheet: IssuedSheet, owner: string): boolean;
  /** The sheet and its state, only for the link that owns it: an id of another link is an unknown id. */
  find(
    id: string,
    owner: string,
  ): { readonly sheet: IssuedSheet; readonly state: SheetMachineState } | undefined;
  /** Whether the sheet is open on click `clicks` (its `find` state's `clicks` when it was asked): not for a later click, nor once it closed. */
  isCurrentClick(id: string, clicks: number): boolean;
  /** Sends an event to a sheet (checked by `find` before): why it was refused, `unknown` for a sheet that is gone, or nothing. */
  dispatch(id: string, event: SheetMachineEvent): SheetMachineRefusal | "unknown" | undefined;
  /** One order at a time, a few in all. `link` is the page's link: its close aborts the attempt. */
  beginOrder(id: string, link: AbortSignal): OrderAttempt | SheetMachineRefusal | "unknown";
  /** The sheet's authorization waits for the merchant; the id is what `port.held` announces. */
  hold(id: string, holdMs: number, isSheetOpen: boolean): string | undefined;
  /** Resolves once the hold is over: resumed, cancelled, expired, released or destroyed. */
  leaveHold(
    id: string,
  ): Promise<{ readonly state: SheetMachineState; readonly event: SheetMachineEvent | undefined }>;
  /** The merchant's confirm of hold `holdId`; absent when it is not the live one. Resolves with the flow's final answer. */
  resume(holdId: string, input: ResumeInput): Promise<ConfirmResult | undefined> | undefined;
  /** The one exit of a flow: ends the authorized or confirming state and answers a merchant's resume. */
  finish(id: string, shouldKeepSheet: boolean, result?: ConfirmResult): void;
  /** The link closed: its sheets are cancelled and closed, a hold ends; a flow that already runs ends itself, and its sheet closes then. */
  release(owner: string): void;
  /** The payment data was refreshed: every idle sheet is forgotten. */
  invalidate(): void;
  /** The session ended: every sheet is closed at once, and a hold nobody resumed ends (a resumed one waits for its flow). */
  dispose(): void;
}

// The sheet's next order request. The page's link closing aborts it, and so does the registry when the sheet leaves it.
function beginAttempt(entry: Entry, link: AbortSignal): OrderAttempt | SheetMachineRefusal {
  const refused = entry.holder.dispatch({ type: "order.begin" });
  if (refused !== undefined) return refused;
  const current = entry.holder.get();
  if (current.type !== "ordering") return current.type;
  const { attempt } = current;
  const mine = new AbortController();
  const handleLinkAbort = (): void => {
    mine.abort(link.reason);
  };
  if (link.aborted) handleLinkAbort();
  else link.addEventListener("abort", handleLinkAbort, { once: true });
  entry.attempt = mine;
  return {
    signal: mine.signal,
    issue(orderId) {
      link.removeEventListener("abort", handleLinkAbort);
      if (mine.signal.aborted) return false;
      return entry.holder.dispatch({ type: "order.issued", attempt, orderId }) === undefined;
    },
    fail() {
      link.removeEventListener("abort", handleLinkAbort);
      return entry.holder.dispatch({ type: "order.failed", attempt }) === undefined;
    },
  };
}

export function createWalletSheets({
  clock,
  onError,
}: {
  readonly clock: ClockPort;
  readonly onError: (error: unknown) => void;
}): WalletSheets {
  const entries = new Map<string, Entry>();
  const holds = new Map<string, Hold>();
  const listeners = new Set<() => void>();
  // Links that closed, and the session's end: no sheet is issued for them any more.
  const released = new Set<string>();
  const life = { isDisposed: false };
  let holdCount = 0;
  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        onError(error);
      }
    }
  };
  const settleHolds = (sheetId: string | undefined, result: ConfirmResult | undefined): void => {
    for (const [holdId, hold] of holds) {
      if (sheetId !== undefined && hold.sheetId !== sheetId) continue;
      holds.delete(holdId);
      hold.settle(result);
    }
  };
  const dispatch: WalletSheets["dispatch"] = (id, event) => {
    const entry = entries.get(id);
    return entry === undefined ? "unknown" : entry.holder.dispatch(event);
  };

  return {
    issue(sheet, owner) {
      if (life.isDisposed || released.has(owner)) return false;
      const holder = createHolder<SheetMachineState, SheetMachineEvent, SheetMachineRefusal>(
        { type: "idle", orders: 0, clicks: 0 },
        sheetTransition,
        onError,
      );
      const entry: Entry = { sheet, owner, holder, attempt: undefined };
      const stopTimers = armTimers(holder, sheetTimers, clock);
      holder.subscribe((state, previous) => {
        // Leaving an order request ends it, whatever the reason.
        if (
          previous.type === "ordering" &&
          !(state.type === "ordering" && state.attempt === previous.attempt)
        ) {
          entry.attempt?.abort();
        }
        if (state.type === "closed") {
          stopTimers();
          entries.delete(sheet.id);
        }
        notify();
      });
      entries.set(sheet.id, entry);
      return true;
    },
    isCurrentClick(id, clicks) {
      const entry = entries.get(id);
      return entry !== undefined && isCurrentClick(entry.holder.get(), clicks);
    },
    find(id, owner) {
      const entry = entries.get(id);
      return entry?.owner === owner ? { sheet: entry.sheet, state: entry.holder.get() } : undefined;
    },
    dispatch,
    beginOrder(id, link) {
      const entry = entries.get(id);
      return entry === undefined ? "unknown" : beginAttempt(entry, link);
    },
    hold(id, holdMs, isSheetOpen) {
      holdCount += 1;
      const holdId = `hold_${holdCount}`;
      if (dispatch(id, { type: "hold", holdId, holdMs, isSheetOpen }) !== undefined)
        return undefined;
      let settle: Hold["settle"] = () => undefined;
      const result = new Promise<ConfirmResult | undefined>((done) => {
        settle = done;
      });
      holds.set(holdId, { sheetId: id, result, settle });
      return holdId;
    },
    leaveHold(id) {
      const entry = entries.get(id);
      return entry === undefined
        ? Promise.resolve({ state: { type: "closed", reason: "destroyed" }, event: undefined })
        : until(entry.holder, (state) => state.type !== "held");
    },
    resume(holdId, input) {
      const hold = holds.get(holdId);
      if (hold === undefined) return undefined;
      return dispatch(hold.sheetId, { type: "resume", holdId, input }) === undefined
        ? hold.result
        : undefined;
    },
    finish(id, shouldKeepSheet, result) {
      dispatch(id, { type: "finish", keepsSheet: shouldKeepSheet });
      // The link closed while the flow ran (a release is refused then): the sheet is freed now, whatever it went back to.
      const entry = entries.get(id);
      if (entry !== undefined && released.has(entry.owner)) dispatch(id, { type: "release" });
      settleHolds(id, result);
    },
    release(owner) {
      released.add(owner);
      for (const [id, entry] of [...entries])
        if (entry.owner === owner) dispatch(id, { type: "release" });
    },
    invalidate() {
      for (const id of [...entries.keys()]) dispatch(id, { type: "invalidate" });
    },
    dispose() {
      life.isDisposed = true;
      // Only a hold nothing was sent for is ended here; a confirm already sent is answered by its flow's `finish` with the real result.
      const untouched = [...holds.values()].filter(
        (hold) => entries.get(hold.sheetId)?.holder.get().type === "held",
      );
      for (const id of [...entries.keys()]) dispatch(id, { type: "destroy" });
      for (const hold of untouched) settleHolds(hold.sheetId, undefined);
    },
    isOccupied(exceptId) {
      for (const [id, entry] of entries) {
        if (id !== exceptId && isOccupied(entry.holder.get())) return true;
      }
      return false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
