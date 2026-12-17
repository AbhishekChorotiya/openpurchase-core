// Tests for the sheet lock: open until closed, or until the hold cap.
import { describe, expect, it } from "vitest";

import { createSheetLock, MAX_SHEET_HOLD_MS } from "./sheet-lock.js";
import { fakeClock } from "./wallets.fixtures.js";

describe("createSheetLock", () => {
  it("is open from open() until close()", () => {
    const lock = createSheetLock(fakeClock());
    expect(lock.isOpen()).toBe(false);
    lock.open();
    expect(lock.isOpen()).toBe(true);
    lock.close();
    expect(lock.isOpen()).toBe(false);
  });

  it("lets go at the hold cap, so an abandoned sheet cannot block the merchant", () => {
    const clock = fakeClock();
    const lock = createSheetLock(clock);
    lock.open();
    clock.advance(MAX_SHEET_HOLD_MS - 1);
    expect(lock.isOpen()).toBe(true);
    clock.advance(1);
    expect(lock.isOpen()).toBe(false);
  });

  it("restarts the cap when opened again", () => {
    const clock = fakeClock();
    const lock = createSheetLock(clock);
    lock.open();
    clock.advance(MAX_SHEET_HOLD_MS - 1);
    lock.open();
    clock.advance(MAX_SHEET_HOLD_MS - 1);
    expect(lock.isOpen()).toBe(true);
  });
});
