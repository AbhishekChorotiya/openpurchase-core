// One wallet sheet as a transition table. A sheet is issued for one payment-data version and used again after every payment
// attempt (`idle`). The state says what is going on with it, so "is a sheet occupied" has one answer (`isOccupied`). Effects
// (aborting an order request, logging, the merchant's resume promise) live in `wallet-sheets.ts`, which observes the state.
import type { PlannedFieldId } from "../../../forms/types.js";
import type { Moved, Timer } from "../../../runtime/machine.js";
import type { Sensitive } from "../../../lib/brand.js";

// Orders a sheet may create in its life, and how long a click may go unanswered (the customer closed the tab, a lost link).
export const MAX_ORDERS_PER_SHEET = 3;
export const MAX_SHEET_HOLD_MS = 10 * 60_000;

// What the merchant's confirm adds when it resumes the hold.
export interface ResumeInput {
  readonly returnUrl?: string | undefined;
  // SECURITY: customer data; merged over the sheet's contacts.
  readonly fields?: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined;
}

// What every live state carries: the orders made and the clicks so far. `clicks` is the id of the current click (an attempt of
// the vendor sheet), so a late answer to an earlier click is told apart from the current one (`isCurrentClick`).
interface Carried {
  readonly orders: number;
  readonly clicks: number;
}

// `isCapDue`: the click's cap ran out while a flow held the sheet; the flow's end then closes the sheet instead of opening it again.
export type SheetMachineState =
  // Issued and shown on the page; nothing is going on (or the last attempt ended).
  | ({ readonly type: "idle" } & Carried)
  // The vendor sheet or popup is open. `orderId` is the order a popup may approve (PayPal).
  // SECURITY: the id goes to the wallet's own page and nowhere else; it is never logged.
  | ({
      readonly type: "open";
      readonly orderId: Sensitive<string> | undefined;
    } & Carried)
  // PayPal: the order request of attempt `attempt` is in flight.
  | ({ readonly type: "ordering"; readonly attempt: number } & Carried)
  // The customer approved and the start gate let it through; the flow runs until `finish`.
  | ({ readonly type: "authorized"; readonly isCapDue: boolean } & Carried)
  // Manual confirmation: the token waits in controller memory for the merchant's confirm of `holdId`, for `holdMs`.
  // `isSheetOpen`: the wallet's own sheet is still on screen (Apple), so its cancel ends the hold.
  | ({
      readonly type: "held";
      readonly holdId: string;
      readonly holdMs: number;
      readonly isSheetOpen: boolean;
      readonly isCapDue: boolean;
    } & Carried)
  // The merchant resumed the hold; the confirm runs.
  | ({ readonly type: "confirming"; readonly isCapDue: boolean } & Carried)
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

const idle = ({ orders, clicks }: Carried): SheetMachineState => ({ type: "idle", orders, clicks });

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
          return {
            to: {
              type: "open",
              orders: state.orders,
              clicks: state.clicks + 1,
              orderId: undefined,
            },
          };
        case "order.begin":
          return beginOrder(state);
        case "authorize":
          return { to: authorized(state) };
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
          return { to: authorized(state) };
        case "release":
          return { to: { type: "closed", reason: "released" } };
        default:
          return { refused: state.type };
      }
    case "ordering":
      switch (event.type) {
        case "order.issued":
          return event.attempt === state.attempt
            ? {
                to: {
                  type: "open",
                  orders: state.orders,
                  clicks: state.clicks,
                  orderId: event.orderId,
                },
              }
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
              clicks: state.clicks,
              holdId: event.holdId,
              holdMs: event.holdMs,
              isSheetOpen: event.isSheetOpen,
              isCapDue: state.isCapDue,
            },
          };
        // The cap ran out under a running flow: it is remembered, the flow is not touched.
        case "cap.due":
          return { to: { ...state, isCapDue: true } };
        case "finish":
          return { to: finished(state, event.keepsSheet) };
        default:
          return { refused: state.type };
      }
    case "held":
      switch (event.type) {
        case "resume":
          return event.holdId === state.holdId
            ? {
                to: {
                  type: "confirming",
                  orders: state.orders,
                  clicks: state.clicks,
                  isCapDue: state.isCapDue,
                },
              }
            : { refused: "stale" };
        // A closed wallet's page cancels about a click it refused, not about the held authorization.
        case "cancel":
          return state.isSheetOpen ? { to: idle(state) } : { refused: state.type };
        case "cap.due":
          return { to: { ...state, isCapDue: true } };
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
        case "cap.due":
          return { to: { ...state, isCapDue: true } };
        case "finish":
          return { to: finished(state, event.keepsSheet) };
        default:
          return { refused: state.type };
      }
    case "closed":
      return { refused: state.type };
  }
}

function beginOrder(state: Carried): Moved<SheetMachineState, SheetMachineRefusal> {
  return state.orders >= MAX_ORDERS_PER_SHEET
    ? { refused: "limit" }
    : {
        to: {
          type: "ordering",
          orders: state.orders + 1,
          clicks: state.clicks,
          attempt: state.orders + 1,
        },
      };
}

const authorized = ({ orders, clicks }: Carried): SheetMachineState => ({
  type: "authorized",
  orders,
  clicks,
  isCapDue: false,
});

// The same click goes on after Google's invalid payment data, under the cap it already runs, unless that ran out meanwhile.
function finished(
  state: Carried & { readonly isCapDue: boolean },
  shouldKeepSheet: boolean,
): SheetMachineState {
  return shouldKeepSheet && !state.isCapDue
    ? { type: "open", orders: state.orders, clicks: state.clicks, orderId: undefined }
    : idle(state);
}

const CAP: Timer<SheetMachineEvent> = {
  key: "cap",
  after: MAX_SHEET_HOLD_MS,
  event: { type: "cap.due" },
};

/** What a state wants armed: one cap from the click, carried through its orders and its flow (until it ran out), and one for the hold. */
export function sheetTimers(state: SheetMachineState): readonly Timer<SheetMachineEvent>[] {
  switch (state.type) {
    case "open":
    case "ordering":
      return [CAP];
    case "authorized":
    case "confirming":
      return state.isCapDue ? [] : [CAP];
    case "held":
      return [
        ...(state.isCapDue ? [] : [CAP]),
        { key: "hold", after: state.holdMs, event: { type: "hold.due" } },
      ];
    case "idle":
    case "closed":
      return [];
  }
}

/** Whether `clicks` is still the current click of an open sheet: a late answer to an earlier click is not. */
export const isCurrentClick = (state: SheetMachineState, clicks: number): boolean =>
  state.type === "open" && state.clicks === clicks;

/** The one answer to "is this sheet in the way": any sheet that is not idle and not closed keeps a click, order, refresh and merchant confirm out. */
export const isOccupied = (state: SheetMachineState): boolean =>
  state.type !== "idle" && state.type !== "closed";
