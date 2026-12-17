// The authorization a manual-confirmation sheet leaves behind: the token waits here, in controller memory, for the
// merchant's explicit confirm. One hold per session; the flow that registered it ends it. A hold has an id that only
// the event announcing it carries, so a confirm can finish exactly that approval and no other.
import type { PlannedFieldId } from "../../forms/types.js";
import type { Sensitive } from "../../lib/sensitive.js";
import type { ConfirmResult } from "../../public/payment-session.js";

// What the merchant's confirm adds when it resumes the hold.
export interface ResumeInput {
  readonly returnUrl?: string | undefined;
  // SECURITY: customer data; merged over the sheet's contacts.
  readonly fields?: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined;
}

export interface Hold {
  readonly id: string;
  // The merchant's confirm; `undefined` when the hold ended without one (expired, link closed, session destroyed).
  readonly resumed: Promise<ResumeInput | undefined>;
  // Ends the hold; `result` goes to the confirm that resumed it.
  end(result?: ConfirmResult): void;
}

export interface WalletHolds {
  // Registers the hold until `signal` aborts or `end` is called; absent when the session already has one.
  begin(signal: AbortSignal): Hold | undefined;
  // Resumes the hold `id` with the merchant's confirm; absent when it is not the live one (ended, already resumed).
  resume(id: string, input: ResumeInput): Promise<ConfirmResult | undefined> | undefined;
  isHeld(): boolean;
  // Ends a hold nobody resumed (session destroyed).
  drop(): void;
}

interface Registered {
  readonly id: string;
  isResumed: boolean;
  readonly resolve: (input: ResumeInput | undefined) => void;
  readonly result: Promise<ConfirmResult | undefined>;
}

export function createWalletHolds(): WalletHolds {
  let current: Registered | undefined;
  let count = 0;
  return {
    begin(signal) {
      if (current !== undefined) return undefined;
      let resolve: Registered["resolve"] = () => undefined;
      let settle: (result: ConfirmResult | undefined) => void = () => undefined;
      const resumed = new Promise<ResumeInput | undefined>((done) => {
        resolve = done;
      });
      const result = new Promise<ConfirmResult | undefined>((done) => {
        settle = done;
      });
      count += 1;
      const mine: Registered = { id: `hold_${count}`, isResumed: false, resolve, result };
      current = mine;
      signal.addEventListener("abort", () => {
        resolve(undefined);
      });
      return {
        id: mine.id,
        resumed,
        end(final) {
          if (current === mine) current = undefined;
          settle(final);
        },
      };
    },
    resume(id, input) {
      if (current?.id !== id || current.isResumed) return undefined;
      current.isResumed = true;
      current.resolve(input);
      return current.result;
    },
    isHeld: () => current !== undefined,
    drop() {
      current?.resolve(undefined);
    },
  };
}
