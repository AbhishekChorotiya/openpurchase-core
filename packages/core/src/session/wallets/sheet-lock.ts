// The flag that an express checkout sheet is open. While it is set a merchant `confirm()` is refused like any running
// flow, but the session is not `busy` and its expiry keeps running, so the hold is capped: a sheet nobody answers
// (closed tab, lost link) must not block the merchant forever.
import type { ClockPort } from "../../ports/clock.js";

export const MAX_SHEET_HOLD_MS = 10 * 60_000;

export interface SheetLock {
  readonly open: () => void;
  readonly close: () => void;
  readonly isOpen: () => boolean;
}

export function createSheetLock(clock: ClockPort): SheetLock {
  let isOpen = false;
  let handle: unknown;
  const close = (): void => {
    isOpen = false;
    clock.clearTimeout(handle);
  };
  return {
    open() {
      close();
      isOpen = true;
      handle = clock.setTimeout(close, MAX_SHEET_HOLD_MS);
    },
    close,
    isOpen: () => isOpen,
  };
}
