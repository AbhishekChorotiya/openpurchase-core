// One wallet sheet as a transition table. A sheet is issued for one payment-data version and used again after every payment
// attempt (`idle`). The state says what is going on with it, so "is a sheet occupied" has one answer (`isOccupied`). Effects
// (aborting an order request, logging, the merchant's resume promise) live in `wallet-sheets.ts`, which observes the state.
import type { PlannedFieldId } from "../../forms/types.js";
import type { Moved, Timer } from "../../lib/machine.js";
import type { Sensitive } from "../../lib/sensitive.js";

// Orders a sheet may create in its life, and how long a click may go unanswered (the customer closed the tab, a lost link).
export const MAX_ORDERS_PER_SHEET = 3;
export const MAX_SHEET_HOLD_MS = 10 * 60_000;

// What the merchant's confirm adds when it resumes the hold.
export interface ResumeInput {
  readonly returnUrl?: string | undefined;
  // SECURITY: customer data; merged over the sheet's contacts.
  readonly fields?: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined;
}

export type SheetMachineState =
  // Issued and shown on the page; nothing is going on (or the last attempt ended).
  | { readonly type: "idle"; readonly orders: number }
  // The vendor sheet or popup is open. `orderId` is the order a popup may approve (PayPal).
  // SECURITY: the id goes to the wallet's own page and nowhere else; it is never logged.
  | {
      readonly type: "open";
      readonly orders: number;
      readonly orderId: Sensitive<string> | undefined;
    }
  // PayPal: the order request of attempt `attempt` is in flight.
  | { readonly type: "ordering"; readonly orders: number; readonly attempt: number }
  // The customer approved and the start gate let it through; the flow runs until `finish`.
  | { readonly type: "authorized"; readonly orders: number }
  // Manual confirmation: the token waits in controller memory for the merchant's confirm of `holdId`, for `holdMs`.
  // `isSheetOpen`: the wallet's own sheet is still on screen (Apple), so its cancel ends the hold.
  | {
      readonly type: "held";
      readonly orders: number;
      readonly holdId: string;
      readonly holdMs: number;
      readonly isSheetOpen: boolean;
    }
  // The merchant resumed the hold; the confirm runs.
  | { readonly type: "confirming"; readonly orders: number }
  // Invalidated by a refresh, released with its link, or the session ended. Terminal: the registry forgets the sheet.
  | { readonly type: "closed"; readonly reason: "invalidated" | "released" | "destroyed" };

export type SheetMachineEvent =
  | { readonly type: "click" }
  | { readonly type: "order.begin" }
  | { readonly type: "order.issued"; readonly attempt: number; readonly orderId: Sensitive<string> }
  | { readonly type: "order.failed"; readonly attempt: number }
  // The customer closed the sheet or popup.
  | { readonly type: "cancel" }
  // The page's link closed.
  | { readonly type: "release" }
  | { readonly type: "authorize" }
  | {
      readonly type: "hold";
      readonly holdId: string;
      readonly holdMs: number;
      readonly isSheetOpen: boolean;
    }
  | { readonly type: "resume"; readonly holdId: string; readonly input: ResumeInput }
  // The flow ended. `keepsSheet`: the sheet stays open for another try (Google's invalid payment data).
  | { readonly type: "finish"; readonly keepsSheet: boolean }
  | { readonly type: "invalidate" }
  | { readonly type: "destroy" }
  // Fed by the timers below, never by a caller.
  | { readonly type: "cap.due" }
  | { readonly type: "hold.due" };

// A refused event names the state that refused it, or why the table did.
export type SheetMachineRefusal = SheetMachineState["type"] | "limit" | "stale";

const idle = (state: { readonly orders: number }): SheetMachineState => ({
  type: "idle",
  orders: state.orders,
});

export function sheetTransition(
  state: SheetMachineState,
  event: SheetMachineEvent,
): Moved<SheetMachineState, SheetMachineRefusal> {
  if (event.type === "destroy") {
    return state.type === "closed"
      ? { refused: "closed" }
      : { to: { type: "closed", reason: "destroyed" } };
  }
  switch (state.type) {
    case "idle":
      switch (event.type) {
        case "click":
          return { to: { type: "open", orders: state.orders, orderId: undefined } };
        case "order.begin":
          return beginOrder(state);
        case "authorize":
          return { to: { type: "authorized", orders: state.orders } };
        case "release":
          return { to: { type: "closed", reason: "released" } };
        case "invalidate":
          return { to: { type: "closed", reason: "invalidated" } };
        default:
          return { refused: state.type };
      }
    case "open":
      switch (event.type) {
        // A second click on an open sheet keeps it (and its cap).
        case "click":
          return { to: state };
        case "order.begin":
          return beginOrder(state);
        case "cancel":
        case "cap.due":
          return { to: idle(state) };
        case "authorize":
          return { to: { type: "authorized", orders: state.orders } };
        case "release":
          return { to: { type: "closed", reason: "released" } };
        default:
          return { refused: state.type };
      }
    case "ordering":
      switch (event.type) {
        case "order.issued":
          return event.attempt === state.attempt
            ? { to: { type: "open", orders: state.orders, orderId: event.orderId } }
            : { refused: "stale" };
        case "order.failed":
          return event.attempt === state.attempt ? { to: idle(state) } : { refused: "stale" };
        case "cancel":
        case "cap.due":
          return { to: idle(state) };
        case "release":
          return { to: { type: "closed", reason: "released" } };
        default:
          return { refused: state.type };
      }
    case "authorized":
      switch (event.type) {
        case "hold":
          return {
            to: {
              type: "held",
              orders: state.orders,
              holdId: event.holdId,
              holdMs: event.holdMs,
              isSheetOpen: event.isSheetOpen,
            },
          };
        case "finish":
          return { to: finished(state, event.keepsSheet) };
        default:
          return { refused: state.type };
      }
    case "held":
      switch (event.type) {
        case "resume":
          return event.holdId === state.holdId
            ? { to: { type: "confirming", orders: state.orders } }
            : { refused: "stale" };
        // A closed wallet's page cancels about a click it refused, not about the held authorization.
        case "cancel":
          return state.isSheetOpen ? { to: idle(state) } : { refused: state.type };
        case "hold.due":
        case "finish":
          return { to: idle(state) };
        case "release":
          return { to: { type: "closed", reason: "released" } };
        default:
          return { refused: state.type };
      }
    case "confirming":
      switch (event.type) {
        case "finish":
          return { to: finished(state, event.keepsSheet) };
        default:
          return { refused: state.type };
      }
    case "closed":
      return { refused: state.type };
  }
}

function beginOrder(state: {
  readonly orders: number;
}): Moved<SheetMachineState, SheetMachineRefusal> {
  return state.orders >= MAX_ORDERS_PER_SHEET
    ? { refused: "limit" }
    : { to: { type: "ordering", orders: state.orders + 1, attempt: state.orders + 1 } };
}

function finished(state: { readonly orders: number }, keepsSheet: boolean): SheetMachineState {
  return keepsSheet ? { type: "open", orders: state.orders, orderId: undefined } : idle(state);
}

/** What a state wants armed: one cap from the click carried through its orders, and one for the hold. */
export function sheetTimers(state: SheetMachineState): readonly Timer<SheetMachineEvent>[] {
  switch (state.type) {
    case "open":
    case "ordering":
      return [{ key: "cap", after: MAX_SHEET_HOLD_MS, event: { type: "cap.due" } }];
    case "held":
      return [{ key: "hold", after: state.holdMs, event: { type: "hold.due" } }];
    case "idle":
    case "authorized":
    case "confirming":
    case "closed":
      return [];
  }
}

/** The one answer to "is this sheet in the way": any sheet that is not idle and not closed keeps a click, order, refresh and merchant confirm out. */
export const isOccupied = (state: SheetMachineState): boolean =>
  state.type !== "idle" && state.type !== "closed";
